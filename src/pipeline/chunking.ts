import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PipelineError } from '@/common/errors';

const run = promisify(execFile);
const MEDIA_TIMEOUT_MS = 10 * 60_000;

export interface AudioChunk {
  index: number;
  path: string;
  /** Offset of this chunk within the original recording, in seconds. */
  offset: number;
  duration: number;
  cleanup: () => Promise<void>;
}

/**
 * Locates silent gaps so a cut lands between words rather than through one.
 * A boundary in the middle of a word loses that word twice: once at the end of
 * one chunk and once at the start of the next.
 */
async function findSilenceMidpoints(audioPath: string): Promise<number[]> {
  const stderr = await run('ffmpeg', [
    '-i', audioPath,
    '-af', 'silencedetect=noise=-30dB:d=0.4',
    '-f', 'null', '-',
  ], { maxBuffer: 64 * 1024 * 1024, timeout: MEDIA_TIMEOUT_MS }).then(
    (result) => result.stderr,
    (error: unknown) => (error as { stderr?: string }).stderr ?? '',
  );

  const starts = [...stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));

  const midpoints: number[] = [];
  for (let i = 0; i < Math.min(starts.length, ends.length); i += 1) {
    midpoints.push(((starts[i] ?? 0) + (ends[i] ?? 0)) / 2);
  }
  return midpoints;
}

async function totalDuration(audioPath: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'csv=p=0',
    audioPath,
  ], { timeout: 30_000 });
  return Number(stdout.trim());
}

/** Pure boundary selection, exported so silence snapping is unit-testable. */
export function chooseChunkBoundaries(
  duration: number,
  silences: number[],
  targetSeconds: number,
  snapWindow = 20,
): number[] {
  const boundaries: number[] = [0];
  let target = targetSeconds;

  while (target < duration - snapWindow) {
    const previous = boundaries[boundaries.length - 1] ?? 0;
    const snapped = silences
      .filter((silence) => Math.abs(silence - target) <= snapWindow && silence > previous + 1)
      .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];

    boundaries.push(snapped ?? target);
    target = (boundaries[boundaries.length - 1] ?? target) + targetSeconds;
  }
  boundaries.push(duration);
  return boundaries;
}

/**
 * Splits a recording into chunks of roughly `targetSeconds`, snapping each
 * boundary to the nearest silence within `snapWindow` seconds.
 *
 * Silence detection is a single pass over the file, done once up front, rather
 * than per chunk — scanning the whole recording for every boundary turns a
 * linear job into a quadratic one.
 */
export async function splitIntoChunks(
  audioPath: string,
  targetSeconds: number,
  snapWindow = 20,
): Promise<AudioChunk[]> {
  const duration = await totalDuration(audioPath);
  const workDir = await mkdtemp(join(tmpdir(), 'call-chunks-'));
  const cleanup = async (): Promise<void> => { await rm(workDir, { recursive: true, force: true }); };

  if (duration <= targetSeconds) {
    return [{ index: 0, path: audioPath, offset: 0, duration, cleanup: async () => {} }];
  }

  const silences = await findSilenceMidpoints(audioPath);
  const boundaries = chooseChunkBoundaries(duration, silences, targetSeconds, snapWindow);

  const chunks: AudioChunk[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const offset = boundaries[i] ?? 0;
    const chunkDuration = (boundaries[i + 1] ?? duration) - offset;
    const path = join(workDir, `chunk-${String(i).padStart(3, '0')}.wav`);

    try {
      await run('ffmpeg', [
        '-loglevel', 'error', '-y',
        '-ss', String(offset),
        '-t', String(chunkDuration),
        '-i', audioPath,
        '-c', 'copy',
        path,
      ], { timeout: MEDIA_TIMEOUT_MS });
    } catch (error) {
      await cleanup();
      throw new PipelineError('chunking', `Failed to extract chunk ${i}`, { cause: error });
    }

    chunks.push({
      index: i,
      path,
      offset,
      duration: chunkDuration,
      cleanup: async () => {},
    });
  }

  // Only the final chunk removes the shared working directory.
  const last = chunks[chunks.length - 1];
  if (last) last.cleanup = cleanup;

  return chunks;
}
