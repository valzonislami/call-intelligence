import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PipelineError } from '@/common/errors';

const run = promisify(execFile);
const PROBE_TIMEOUT_MS = 30_000;
const NORMALIZE_TIMEOUT_MS = 10 * 60_000;

export interface AudioProfile {
  duration_seconds: number;
  sample_rate: number;
  channels: number;
  codec: string;
}

export interface PreprocessOptions {
  /** Telephony audio is often 8kHz; Whisper expects 16kHz. */
  targetSampleRate?: number;
  /** Attenuates steady background noise. Costs a little accuracy on clean audio. */
  denoise?: boolean;
}

export async function probe(audioPath: string): Promise<AudioProfile> {
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=sample_rate,channels,codec_name',
      '-show_entries', 'format=duration',
      '-of', 'json',
      audioPath,
    ], { timeout: PROBE_TIMEOUT_MS });

    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ sample_rate?: string; channels?: number; codec_name?: string }>;
      format?: { duration?: string };
    };

    const stream = parsed.streams?.[0];
    if (!stream) {
      throw new PipelineError('preprocess', 'File contains no audio stream');
    }

    const duration = Number(parsed.format?.duration ?? 0);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new PipelineError('preprocess', 'Audio duration is missing or invalid');
    }

    return {
      duration_seconds: duration,
      sample_rate: Number(stream.sample_rate ?? 0),
      channels: Number(stream.channels ?? 0),
      codec: String(stream.codec_name ?? 'unknown'),
    };
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    throw new PipelineError('preprocess', `Could not read audio file: ${audioPath}`, { cause: error });
  }
}

export async function normalize(
  inputPath: string,
  outputPath: string,
  options: PreprocessOptions = {},
): Promise<AudioProfile> {
  const targetSampleRate = options.targetSampleRate ?? 16_000;

  const filters = [
    // Telephony band-pass: drop rumble and hiss outside the range of speech.
    'highpass=f=80',
    'lowpass=f=7500',
    'dynaudnorm=f=200',
  ];
  if (options.denoise) {
    filters.unshift('afftdn=nf=-25');
  }

  try {
    await run('ffmpeg', [
      '-loglevel', 'error',
      '-y',
      '-i', inputPath,
      '-ac', '1',
      '-ar', String(targetSampleRate),
      '-af', filters.join(','),
      '-c:a', 'pcm_s16le',
      outputPath,
    ], { maxBuffer: 16 * 1024 * 1024, timeout: NORMALIZE_TIMEOUT_MS });
  } catch (error) {
    throw new PipelineError('preprocess', 'Audio normalisation failed', { cause: error });
  }

  return probe(outputPath);
}
