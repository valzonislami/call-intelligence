import { extname } from "node:path";
import { createReadStream } from "node:fs";
import { Prisma } from "@prisma/client";
import { config } from "@/config";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "@/common/errors";
import { logger } from "@/common/logger";
import type {
  CallAnalysisResult,
  CallMetadata,
  CallRecord,
} from "@/common/types";
import { probe } from "@/pipeline/preprocess";
import { enqueueCall } from "@/queue/call.queue";
import { audioKey, storage } from "@/storage";
import { callsRepository } from "./calls.repository";

export interface SubmitCallInput {
  metadata: CallMetadata;
  audio: { path: string; size: number; originalName: string; mimeType: string };
}

const ACCEPTED_EXTENSIONS = new Set([
  ".wav",
  ".mp3",
  ".m4a",
  ".flac",
  ".ogg",
  ".opus",
  ".aac",
  ".wma",
]);

export const callsService = {

  async submit(input: SubmitCallInput): Promise<CallRecord> {
    const { metadata, audio } = input;

    const extension = extname(audio.originalName).toLowerCase();
    if (!ACCEPTED_EXTENSIONS.has(extension)) {
      throw new ValidationError(
        `Unsupported audio format: ${extension || "unknown"}`,
        [`Accepted formats: ${[...ACCEPTED_EXTENSIONS].join(", ")}`],
      );
    }

    let profile;
    try {
      profile = await probe(audio.path);
    } catch {
      throw new ValidationError(
        "Uploaded file is not a readable audio recording",
      );
    }
    if (
      !Number.isFinite(profile.duration_seconds) ||
      profile.duration_seconds <= 0
    ) {
      throw new ValidationError("Audio duration could not be determined");
    }
    if (profile.duration_seconds > config.ingestion.maxAudioDurationSeconds) {
      throw new ValidationError(
        `Audio exceeds the ${config.ingestion.maxAudioDurationSeconds}-second duration limit`,
      );
    }

    const key = audioKey(metadata.call_id, extension.replace(".", ""));
    let record: CallRecord;
    try {
      // Use the DB uniqueness constraint for idempotency and prevent concurrent submissions from overwriting recordings.
      record = await callsRepository.create({
        callId: metadata.call_id,
        audioKey: key,
        metadata,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ValidationError(
          `Call already submitted: ${metadata.call_id}`,
        );
      }
      throw error;
    }

    try {
      await storage.put(key, createReadStream(audio.path));
    } catch (error) {
      await storage.delete(key).catch(() => {});
      await callsRepository.delete(metadata.call_id).catch(async () => {
        await callsRepository
          .markFailed(metadata.call_id, "Audio storage failed")
          .catch(() => {});
      });
      throw new ServiceUnavailableError(
        "Audio could not be stored; the call was not queued",
        error,
      );
    }

    try {
      await enqueueCall({
        call_id: metadata.call_id,
        audio_key: key,
        metadata,
      });
    } catch (error) {
      // If Redis fails after Postgres accepts the call, mark it failed but keep the audio for inspection or retry.
      await callsRepository
        .markFailed(metadata.call_id, "Queue submission failed")
        .catch(() => {});
      throw new ServiceUnavailableError(
        "Queue is unavailable; the call was not queued",
        error,
      );
    }

    logger.info(
      {
        call_id: metadata.call_id,
        bytes: audio.size,
        duration_seconds: profile.duration_seconds,
        codec: profile.codec,
      },
      "call queued",
    );

    return record;
  },

  async status(callId: string): Promise<CallRecord> {
    const record = await callsRepository.find(callId);
    if (!record) throw new NotFoundError("Call", callId);
    return record;
  },

  /** Newest first, for the dashboard. */
  async list(limit: number, offset: number) {
    return callsRepository.list(limit, offset);
  },

  /** Searches every transcript. Two characters minimum, or it matches everything. */
  async search(term: string) {
    if (term.trim().length < 2) {
      throw new ValidationError("Search term must be at least 2 characters");
    }
    return callsRepository.search(term.trim());
  },


  async result(callId: string): Promise<CallAnalysisResult> {
    const record = await this.status(callId);

    if (record.status !== "completed" || !record.result) {
      throw new ValidationError(
        `Call is not ready: status is ${record.status}`,
      );
    }
    return record.result;
  },
};
