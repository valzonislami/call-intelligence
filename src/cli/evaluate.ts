import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { CallAnalysisResult } from '@/common/types';
import { fromTimestamp } from '@/common/time';

/**
 * Word error rate, the standard ASR metric: the minimum number of word-level
 * substitutions, deletions and insertions needed to turn the hypothesis into
 * the reference, divided by the reference length.
 *
 * Both sides are normalised the same way — lowercased, punctuation stripped —
 * so "Hello," and "hello" do not count as an error. Number formatting is *not*
 * normalised: "555" versus "five five five" counts against the score, which is
 * the honest convention, since a QA reviewer reading the transcript sees the
 * same difference.
 */
function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

interface WerBreakdown {
  wer: number;
  errors: number;
  referenceWords: number;
  hypothesisWords: number;
}

function wordErrorRate(referenceText: string, hypothesisText: string): WerBreakdown {
  const ref = normalize(referenceText);
  const hyp = normalize(hypothesisText);

  // Levenshtein over words, two-row rolling to keep memory linear.
  let previous = Array.from({ length: hyp.length + 1 }, (_, i) => i);

  for (let i = 1; i <= ref.length; i += 1) {
    const current = [i, ...new Array<number>(hyp.length)];
    for (let j = 1; j <= hyp.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }
    previous = current;
  }

  const errors = previous[hyp.length] ?? 0;
  return {
    wer: ref.length ? errors / ref.length : 0,
    errors,
    referenceWords: ref.length,
    hypothesisWords: hyp.length,
  };
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i, ...new Array<number>(b.length)];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function compareEntity(expected: string | null, actual: string | null): 'exact' | 'partial' | 'miss' {
  if (!expected) return actual ? 'miss' : 'exact';
  if (!actual) return 'miss';

  const e = expected.trim().toLowerCase();
  const a = actual.trim().toLowerCase();
  if (e === a) return 'exact';

  // Phone-like values match on digits alone.
  const digits = (s: string): string => s.replace(/\D/g, '');
  if (digits(e).length >= 7 && digits(e) === digits(a)) return 'exact';

  // Shorter form of the same name.
  if (e.includes(a) || a.includes(e)) return 'partial';

  const distance = editDistance(e, a);
  const longest = Math.max(e.length, a.length);
  if (distance <= (longest >= 5 ? 2 : 1)) return 'partial';

  return 'miss';
}

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

export interface SpeakerReferenceTurn {
  start: number;
  end: number;
  speaker: 'Agent' | 'Customer';
}

export function parseSpeakerReference(text: string): SpeakerReferenceTurn[] {
  return text.split('\n').flatMap((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return [];
    const [startRaw, endRaw, speakerRaw] = trimmed.split(/\t+/);
    const start = Number(startRaw);
    const end = Number(endRaw);
    const speaker = speakerRaw?.toLowerCase() === 'agent'
      ? 'Agent'
      : speakerRaw?.toLowerCase() === 'customer' ? 'Customer' : null;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !speaker) {
      throw new Error(`Invalid speaker reference on line ${index + 1}; expected: start<TAB>end<TAB>Agent|Customer`);
    }
    return [{ start, end, speaker }];
  });
}

export function speakerTimeAccuracy(reference: SpeakerReferenceTurn[], result: CallAnalysisResult) {
  const predicted = result.transcript.map((turn) => ({
    start: fromTimestamp(turn.start_time),
    end: fromTimestamp(turn.end_time),
    speaker: turn.speaker,
  }));

  let referenceSeconds = 0;
  let correctSeconds = 0;
  for (const expected of reference) {
    const duration = expected.end - expected.start;
    referenceSeconds += duration;
    let matchingOverlap = 0;
    for (const actual of predicted) {
      const overlap = Math.max(0, Math.min(expected.end, actual.end) - Math.max(expected.start, actual.start));
      if (actual.speaker === expected.speaker) matchingOverlap += overlap;
    }
    correctSeconds += Math.min(duration, matchingOverlap);
  }

  return {
    accuracy: referenceSeconds > 0 ? correctSeconds / referenceSeconds : 0,
    correctSeconds,
    referenceSeconds,
  };
}

async function main(): Promise<void> {
  const resultPath = flag('result');
  const referencePath = flag('reference');

  if (!resultPath || !referencePath) {
    console.error(
      'usage: npm run evaluate -- --result <result.json> --reference <ref.txt>\n' +
      '         [--speaker-reference <turns.tsv>]\n' +
      '         [--agent-name NAME] [--customer-name NAME] [--phone NUMBER]',
    );
    process.exit(1);
  }

  const result = JSON.parse(await readFile(resultPath, 'utf8')) as CallAnalysisResult;

  // Reference lines that are only timestamps or speaker tags carry no words.
  const referenceText = (await readFile(referencePath, 'utf8'))
    .split('\n')
    .filter((line) => !/^\s*(\d{2}:\d{2}(:\d{2})?|agent:?|customer:?)\s*$/i.test(line))
    .join('\n');

  const hypothesisText = result.transcript.map((turn) => turn.text).join(' ');
  const wer = wordErrorRate(referenceText, hypothesisText);

  console.log('── Transcription ─────────────────────────────');
  console.log(`  reference words   ${wer.referenceWords}`);
  console.log(`  hypothesis words  ${wer.hypothesisWords}`);
  console.log(`  word errors       ${wer.errors}`);
  console.log(`  WER               ${(wer.wer * 100).toFixed(1)}%`);

  const expectations: Array<[label: string, expected: string | undefined, actual: string | null]> = [
    ['agent_name', flag('agent-name'), result.extracted_metadata.agent_name],
    ['customer_name', flag('customer-name'), result.extracted_metadata.customer_name],
    ['customer_phone_number', flag('phone'), result.extracted_metadata.customer_phone_number],
  ];

  const provided = expectations.filter(([, expected]) => expected !== undefined);
  if (provided.length > 0) {
    console.log('\n── Entity extraction ─────────────────────────');
    let exact = 0;
    let partial = 0;
    for (const [label, expected, actual] of provided) {
      const verdict = compareEntity(expected ?? null, actual);
      if (verdict === 'exact') exact += 1;
      if (verdict === 'partial') partial += 1;
      console.log(`  ${label.padEnd(24)} expected "${expected}"  got "${actual ?? 'null'}"  → ${verdict}`);
    }
    console.log(`  exact ${exact}/${provided.length}, partial ${partial}/${provided.length}`);
  }

  const speakerReferencePath = flag('speaker-reference');
  if (speakerReferencePath) {
    const reference = parseSpeakerReference(await readFile(speakerReferencePath, 'utf8'));
    const score = speakerTimeAccuracy(reference, result);
    console.log('\n── Speaker assignment ────────────────────────');
    console.log(`  labelled seconds   ${score.referenceSeconds.toFixed(1)}`);
    console.log(`  correct seconds    ${score.correctSeconds.toFixed(1)}`);
    console.log(`  time accuracy      ${(score.accuracy * 100).toFixed(1)}%`);
  } else {
    console.log(
      '\nSpeaker accuracy was not scored. Pass --speaker-reference with TSV rows:\n' +
      'start_seconds<TAB>end_seconds<TAB>Agent|Customer',
    );
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
