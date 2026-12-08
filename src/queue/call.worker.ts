import { Worker, type Job } from 'bullmq';
import { config } from '@/config';
import { callLogger, logger } from '@/common/logger';
import { isRetryable } from '@/common/errors';
import type { CallJobData } from '@/common/types';
import { processCall } from '@/pipeline';
import { callsRepository } from '@/modules/calls/calls.repository';
import { resultKey, storage } from '@/storage';
import { QUEUE_NAME, redis } from './connection';

/**
 * Runs the pipeline for one call.
 *
 * The worker owns lifecycle only: state transitions, persistence of the result,
 * and error classification. All processing logic lives in the pipeline module,
 * which keeps that logic testable without a queue or a Redis instance.
 */
async function handle(job: Job<CallJobData>): Promise<void> {
  const { call_id: callId } = job.data;
  const log = callLogger(callId);
  await callsRepository.markProcessing(callId);
  log.info({ attempt: job.attemptsMade + 1 }, 'processing started');

  try {
    const { result, timings, language } = await processCall(job.data);

    await storage.put(resultKey(callId), Buffer.from(JSON.stringify(result, null, 2)));
    await callsRepository.saveResult(callId, result, { timings, language });

    const total = Object.values(timings).reduce((sum, ms) => sum + ms, 0);
    log.info(
      { timings, total_ms: total, audio_seconds: result.call_duration_seconds },
      'processing completed',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retryable = isRetryable(error);
    const attemptsLeft = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    const willRetry = retryable && attemptsLeft;

    log.error({ err: error, retryable, willRetry }, 'processing failed');

    if (!willRetry) {
      // `discard()` stops BullMQ scheduling another attempt. Without it the
      // queue retries every failure regardless of classification, so a file
      // that can never be decoded is transcribed three times and the call
      // record cycles FAILED -> PROCESSING -> FAILED as attempts burn down.
      if (!retryable) job.discard();
      await callsRepository.markFailed(callId, message);
    }
    throw error;
  }
}

export function startWorker(): Worker<CallJobData> {
  const worker = new Worker<CallJobData>(QUEUE_NAME, handle, {
    connection: redis,
    concurrency: config.workerConcurrency,
    // A 60 minute recording can occupy a worker for minutes. The lock renews
    // while the job is alive, but the window must be generous enough that a
    // slow stage is never mistaken for a dead worker.
    lockDuration: 5 * 60_000,
  });

  worker.on('failed', (job, error) => {
    logger.error({ job_id: job?.id, err: error }, 'job failed');
  });

  worker.on('error', (error) => {
    logger.error({ err: error }, 'worker error');
  });

  return worker;
}
