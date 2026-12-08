import { config } from '@/config';
import { logger } from '@/common/logger';
import type { Segment, Speaker } from '@/common/types';
import { completeJson } from './llm';

/**
 * Labels come back as a single compact string — one character per line, `A` for
 * Agent and `C` for Customer.
 *
 * The obvious schema is an array of `{index, speaker}` objects, and that is what
 * this started as. It cost roughly 1,500 output tokens per window against about
 * 60 for the string form, and output tokens are the expensive direction. Same
 * information, a twentieth of the price.
 */
const LABEL_SCHEMA = {
  type: 'object',
  properties: {
    labels: {
      type: 'string',
      description: 'One character per line in order: A for Agent, C for Customer. No spaces.',
    },
  },
  required: ['labels'],
  additionalProperties: false,
} as const;

const SYSTEM = `You label the speaker of each line in a life insurance sales call transcript.

The Agent works for the insurance company: they greet the caller, introduce
themselves and the company, ask qualifying questions (age, health, cover
amount), quote prices and arrange follow-ups.

The Customer answers those questions, gives personal details, and raises
concerns about price or suitability.

The transcript is machine generated and split into short lines, so a single
sentence may span several lines. Consecutive lines usually belong to the same
speaker; a speaker change normally coincides with a question being answered.

Return one character per line, in order: A for Agent, C for Customer.
Return exactly as many characters as there are lines, with no spaces or
separators. For example, six lines spoken agent, agent, customer, agent,
customer, customer would be "AACACC".`;

/** Segments are labelled in overlapping windows so long calls stay coherent. */
const WINDOW_SIZE = 60;
const OVERLAP = 8;

interface LabelResponse {
  labels: string;
}

async function labelWindow(segments: Segment[], offset: number): Promise<Map<number, Speaker>> {
  const lines = segments.map((segment, i) => `${i + 1}. ${segment.text}`).join('\n');

  const result = await completeJson<LabelResponse>({
    stage: 'speaker-labelling',
    system: SYSTEM,
    schema: LABEL_SCHEMA as unknown as Record<string, unknown>,
    model: config.anthropic.labellingModel,
    disableThinking: true,
    maxTokens: 1024,
    prompt: `Label these ${segments.length} lines:\n${lines}`,
  });

  // A short or over-long reply is survivable: unlabelled positions fall through
  // to the caller's carry-forward rule rather than failing the call.
  const chars = result.labels.replace(/[^AC]/gi, '').toUpperCase();
  const labels = new Map<number, Speaker>();

  for (let i = 0; i < segments.length && i < chars.length; i += 1) {
    labels.set(offset + i, chars[i] === 'C' ? 'Customer' : 'Agent');
  }
  return labels;
}

/**
 * At most this many label requests in flight at once.
 *
 * A two-hour call is roughly 1,600 segments — about thirty windows. Fired all
 * at once they can trip API rate limits, and a rate-limited window is classed
 * retryable, which would send the whole job back through the queue and redo
 * the transcription. A small pool keeps the latency win of concurrency while
 * staying far from the limits; four windows in flight finishes a two-hour call
 * in seconds regardless.
 */
const MAX_CONCURRENT_WINDOWS = 4;

async function inPool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index] as T);
    }
  });

  await Promise.all(workers);
  return results;
}

export async function labelSpeakers(segments: Segment[]): Promise<Speaker[]> {
  if (segments.length === 0) return [];

  // Windows are labelled concurrently. Each one carries 60 lines of dialogue,
  // which is ample context for the model to work out who is selling and who is
  // answering, and the overlap covers the boundaries — so nothing is gained by
  // making window N wait for window N-1. On an hour-long call this is the
  // difference between one round trip and a dozen.
  const starts: number[] = [];
  for (let start = 0; start < segments.length; start += WINDOW_SIZE - OVERLAP) {
    starts.push(start);
    if (start + WINDOW_SIZE >= segments.length) break;
  }

  const windows = await inPool(starts, MAX_CONCURRENT_WINDOWS, (start) =>
    labelWindow(segments.slice(start, start + WINDOW_SIZE), start),
  );

  // Earlier windows win on the overlap, so a label never flips retroactively.
  const labels = new Map<number, Speaker>();
  for (const windowLabels of windows) {
    for (const [index, speaker] of windowLabels) {
      if (!labels.has(index)) labels.set(index, speaker);
    }
  }

  // Any line the model skipped inherits the previous line's speaker, which is
  // the safest guess given consecutive lines usually share a speaker.
  let previous: Speaker = 'Agent';
  return segments.map((_, index) => {
    const label = labels.get(index) ?? previous;
    previous = label;
    return label;
  });
}

/** True when diarization failed to distinguish speakers and labelling should take over. */
export function diarizationFailed(segments: Segment[]): boolean {
  const distinct = new Set(segments.map((segment) => segment.speaker_id));
  const failed = distinct.size < 2;
  if (failed) {
    logger.warn({ distinct: distinct.size }, 'diarization found fewer than two speakers');
  }
  return failed;
}
