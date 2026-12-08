import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { config } from "@/config";
import { PipelineError } from "@/common/errors";
import { logger } from "@/common/logger";
import type { Segment, TranscriptionResult } from "@/common/types";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(projectRoot, "python", "transcribe.py");
const MODEL_STARTUP_FLOOR_MS = 5 * 60_000;
const TIMEOUT_PER_AUDIO_SECOND_MS = 2_000;
const FORCE_KILL_GRACE_MS = 5_000;
const ENGINE_ERROR_TAIL_CHARS = 16_000;

interface PythonPayload {
  language: string;
  duration_seconds: number;
  segments: Segment[];
}

/** One speaker's stretch of the recording, on the original timeline. */
interface SpeakerTurn {
  speaker: string;
  start: number;
  end: number;
}

interface DiarizationPayload {
  speaker_turns: SpeakerTurn[];
  speakers: string[];
}

// Gives model loading a fixed floor, scales longer work with audio duration, and never exceeds the operator-configured hard ceiling.
export function timeoutForAudioDuration(
  durationSeconds: number,
  maxTimeoutMs = config.transcription.timeoutMs,
): number {
  const scaled =
    Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.ceil(durationSeconds * TIMEOUT_PER_AUDIO_SECOND_MS)
      : maxTimeoutMs;
  return Math.min(maxTimeoutMs, Math.max(MODEL_STARTUP_FLOOR_MS, scaled));
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    // WhisperX can create descendants that retain CUDA memory after the Python parent exits, so detach the group to let the timeout terminate all of them.
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      logger.warn(
        { err: error, pid, signal },
        "failed to signal speech-engine process group",
      );
    }
  }
}

function executeEngine(
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    let timedOut = false;
    let settled = false;
    let stderrTail = "";

    const child = spawn(config.transcription.pythonBin, [SCRIPT, ...args], {
      detached: true,
      env,
      stdio: ["ignore", "ignore", "pipe"],
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(
        -ENGINE_ERROR_TAIL_CHARS,
      );
    });

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (error) rejectPromise(error);
      else resolvePromise();
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      const pid = child.pid;
      if (pid !== undefined) signalProcessGroup(pid, "SIGTERM");
      else child.kill("SIGTERM");

      setTimeout(() => {
        if (pid !== undefined) signalProcessGroup(pid, "SIGKILL");
        else child.kill("SIGKILL");
        rejectPromise(
          new PipelineError(
            "transcribe",
            `Speech engine exceeded its ${Math.ceil(timeoutMs / 1000)} second timeout`,
            { retryable: false },
          ),
        );
      }, FORCE_KILL_GRACE_MS);
    }, timeoutMs);

    child.once("error", (error) => {
      if (timedOut) return;
      clearTimeout(timeoutTimer);
      finish(error);
    });

    child.once("close", (code, signal) => {
      if (timedOut) return; // The escalation timer owns timeout completion.
      clearTimeout(timeoutTimer);
      if (code === 0) {
        finish();
        return;
      }
      const detail = stderrTail.trim();
      finish(
        new Error(
          `Speech engine exited with code ${code ?? "null"} (signal ${signal ?? "none"})${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
  });
}

/**
 * Invokes the Python speech engine.
 *
 * The engine writes its result to a file rather than stdout: WhisperX and its
 * dependencies log to stdout, and one stray line in the middle of the document
 * breaks the parse. A file removes that failure mode entirely.
 */
async function runEngine<T>(
  args: string[],
  options: { language?: string; durationSeconds: number },
): Promise<T> {
  const outPath = join(tmpdir(), `stt-${randomUUID()}.json`);

  try {
    await executeEngine(
      [...args, "--out", outPath],
      timeoutForAudioDuration(options.durationSeconds),
      {
        ...process.env,
        HUGGINGFACE_TOKEN: config.transcription.huggingfaceToken,
        WHISPER_DEVICE: config.transcription.whisperDevice,
        DIARIZE_DEVICE: config.transcription.diarizeDevice,
        WHISPER_MODEL: config.transcription.whisperModel,
        CALL_LANGUAGE: options.language ?? config.transcription.language,
      },
    );

    return JSON.parse(await readFile(outPath, "utf8")) as T;
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    // Model downloads, OOMs, and CUDA hiccups are retryable; duration-scaled timeouts are not.
    throw new PipelineError("transcribe", "Speech engine failed", {
      retryable: true,
      cause: error,
    });
  } finally {
    await rm(outPath, { force: true });
  }
}

function transcribeArgs(
  audioPath: string,
  options: { offset?: number; diarize: boolean; model: string },
): string[] {
  const args = [audioPath, "--model", options.model];
  if (options.offset && options.offset > 0)
    args.push("--offset", String(options.offset));
  if (!config.transcription.enableAlignment) args.push("--no-align");
  if (!options.diarize) args.push("--no-diarize");
  return args;
}

/**
 * English calls route to the English model, everything else to the
 * multilingual one. The two are the same unless WHISPER_MODEL_EN is set —
 * English-only checkpoints run substantially faster at the same accuracy, so a
 * deployment whose calls are mostly English pins one without giving up the
 * multilingual path for the rest.
 */
function modelFor(language: string): string {
  return language === "en"
    ? config.transcription.whisperModelEnglish
    : config.transcription.whisperModel;
}

/**
 * Assigns each transcribed segment the speaker who was talking during it.
 *
 * Matched by overlap rather than by start time: a segment can begin in a pause
 * or a fraction before the speaker turn it belongs to, and whoever holds the
 * most of the segment is the safer answer than whoever happened to hold its
 * first instant.
 */
function applySpeakerTimeline(
  segments: Segment[],
  turns: SpeakerTurn[],
): Segment[] {
  if (turns.length === 0) return segments;

  return segments.map((segment) => {
    let best: string | null = null;
    let bestOverlap = 0;

    for (const turn of turns) {
      if (turn.end <= segment.start) continue;
      if (turn.start >= segment.end) break; // turns are sorted; nothing later can overlap

      const overlap =
        Math.min(segment.end, turn.end) - Math.max(segment.start, turn.start);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = turn.speaker;
      }
    }

    return { ...segment, speaker_id: best ?? segment.speaker_id };
  });
}

/**
 * Transcribes a whole recording.
 *
 * Short files go through in a single pass. Long ones are split, and that split
 * forces a subtlety: **speaker identity is only meaningful within one
 * diarization run**. Diarizing each chunk separately produces a `SPEAKER_00` per
 * chunk that are unrelated clusters, and merging them yields a transcript where
 * the agent and customer swap identity at every boundary — silently, because
 * the merged output still contains two speaker IDs and looks well formed.
 *
 * So the two concerns are separated. Diarization runs once over the whole file,
 * giving one globally consistent timeline. Transcription runs per chunk, which
 * bounds each model/alignment pass and stops alignment drift accumulating. The
 * current queue retries at call granularity; chunks are not checkpoints. The
 * global timeline is applied to the assembled segments by overlap.
 */
export async function transcribe(
  audioPath: string,
  durationSeconds: number,
  callLanguage?: string,
): Promise<TranscriptionResult> {
  const { chunkThresholdSeconds, huggingfaceToken } = config.transcription;
  const language = callLanguage || config.transcription.language;
  const model = modelFor(language);

  if (durationSeconds <= chunkThresholdSeconds) {
    logger.debug({ durationSeconds, model }, "transcribing in a single pass");
    const payload = await runEngine<PythonPayload>(
      transcribeArgs(audioPath, { diarize: Boolean(huggingfaceToken), model }),
      { language, durationSeconds },
    );
    return {
      segments: payload.segments,
      duration_seconds: payload.duration_seconds || durationSeconds,
      language: payload.language,
    };
  }

  // Whole-file diarization first, so speaker identity is consistent across
  // every chunk that follows.
  let timeline: SpeakerTurn[] = [];
  if (huggingfaceToken) {
    const diarization = await runEngine<DiarizationPayload>(
      [audioPath, "--diarize-only"],
      { durationSeconds },
    );
    timeline = diarization.speaker_turns;
    logger.info(
      { turns: timeline.length, speakers: diarization.speakers.length },
      "diarized whole file",
    );
  }

  const { splitIntoChunks } = await import("./chunking");
  const chunks = await splitIntoChunks(
    audioPath,
    config.transcription.chunkSeconds,
  );
  logger.info(
    { chunks: chunks.length, durationSeconds },
    "transcribing in chunks",
  );

  const segments: Segment[] = [];
  let chunkLanguage = language;

  try {
    for (const chunk of chunks) {
      // Diarization is deliberately off per chunk — the timeline above replaces it.
      // The first chunk's detection stands for the call: a caller does not switch
      // language halfway through, and a later chunk starting on hold music or
      // noise can detect nonsense — even a language with no alignment model,
      // which fails the whole job. Pinning removes that per-chunk lottery.
      const payload = await runEngine<PythonPayload>(
        transcribeArgs(chunk.path, {
          offset: chunk.offset,
          diarize: false,
          model,
        }),
        { language: chunkLanguage, durationSeconds: chunk.duration },
      );
      segments.push(...payload.segments);
      if (chunk.index === 0 && payload.language)
        chunkLanguage = payload.language;
    }
  } finally {
    await chunks[chunks.length - 1]?.cleanup();
  }

  segments.sort((a, b) => a.start - b.start);

  return {
    segments: applySpeakerTimeline(segments, timeline),
    duration_seconds: durationSeconds,
    language: chunkLanguage || "en",
  };
}
