import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callLogger } from '@/common/logger';
import { config } from '@/config';
import { timed } from '@/common/time';
import type { CallAnalysisResult, CallJobData } from '@/common/types';
import { storage } from '@/storage';
import { extractEntities } from './extract';
import { normalize, probe } from './preprocess';
import { diarizationFailed, labelSpeakers } from './speaker-labelling';
import { resolveRoles, toTranscript, toTranscriptFromLabels } from './speakers';
import { transcribe } from './transcribe';

export interface PipelineOutcome {
  result: CallAnalysisResult;
  timings: Record<string, number>;
  /** BCP-47-ish code detected by the speech engine, e.g. "en", "de". */
  language: string;
}

/**
 * The whole pipeline, top to bottom.
 *
 *   download → preprocess → transcribe + diarize → resolve roles → extract → assemble
 *
 * Each stage takes a value and returns a value; nothing reaches into shared
 * state. That is what makes any single stage runnable on its own in a test, and
 * what would let a stage move to its own queue later without rewriting the rest.
 */
export async function processCall(job: CallJobData): Promise<PipelineOutcome> {
  const log = callLogger(job.call_id);
  const timings: Record<string, number> = {};
  const workDir = await mkdtemp(join(tmpdir(), `call-${job.call_id}-`));

  try {
    const sourcePath = join(workDir, 'source');
    const normalizedPath = join(workDir, 'normalized.wav');

    await timed('download', timings, () => storage.download(job.audio_key, sourcePath));

    const source = await probe(sourcePath);
    log.info({ ...source }, 'source audio');

    const normalized = await timed('preprocess', timings, () =>
      normalize(sourcePath, normalizedPath, { denoise: config.transcription.enableDenoise }));

    const transcription = await timed('transcribe', timings, () =>
      transcribe(normalizedPath, normalized.duration_seconds, job.metadata.language));
    log.info({ segments: transcription.segments.length }, 'transcribed');

    /**
     * Two routes to speaker labels.
     *
     * When diarization separated the voices, the only remaining question is
     * which cluster is the agent — a cheap lookup against the call opening.
     *
     * When it did not (one speaker found, or diarization disabled because it is
     * too slow on the available hardware), the transcript itself carries enough
     * signal: a sales call has a clear question-and-answer structure. Labelling
     * from text costs one model call instead of minutes of GPU time.
     */
    const transcript = await timed('speakers', timings, async () => {
      const { segments } = transcription;

      if (diarizationFailed(segments)) {
        log.info('labelling speakers from transcript');
        return toTranscriptFromLabels(segments, await labelSpeakers(segments));
      }

      const roles = await resolveRoles(segments, job.metadata);
      log.info({
        agent_speaker_id: roles.agent_speaker_id,
        customer_speaker_id: roles.customer_speaker_id,
        confidence: roles.confidence,
      }, 'roles resolved from diarization');
      return toTranscript(segments, roles);
    });

    const extracted = await timed('extract', timings, () => extractEntities(transcript, job.metadata));
    log.info({
      agent_name_found: extracted.agent_name !== null,
      customer_name_found: extracted.customer_name !== null,
      customer_phone_found: extracted.customer_phone_number !== null,
    }, 'entities extracted');

    const result: CallAnalysisResult = {
      call_id: job.call_id,
      call_duration_seconds: Math.round(source.duration_seconds),
      extracted_metadata: extracted,
      transcript,
    };

    return { result, timings, language: transcription.language };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export { normalize, probe } from './preprocess';
export { transcribe } from './transcribe';
export { resolveRoles, toTranscript, toTranscriptFromLabels } from './speakers';
export { labelSpeakers, diarizationFailed } from './speaker-labelling';
export { extractEntities, normalizePhone } from './extract';
