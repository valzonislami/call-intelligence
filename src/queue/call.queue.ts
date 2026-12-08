import { Queue } from 'bullmq';
import type { CallJobData } from '@/common/types';
import { QUEUE_NAME, redis } from './connection';

export const callQueue = new Queue<CallJobData>(QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    // Three attempts with exponential backoff. Transient failures (a model
    // timeout, a cold GPU) recover; a corrupt file exhausts them and lands in
    // the failed set for inspection rather than retrying forever.
    attempts: 3,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { age: 24 * 3600, count: 1_000 },
    removeOnFail: { age: 7 * 24 * 3600 },
  },
});

export async function enqueueCall(data: CallJobData): Promise<string> {
  // The call id is the job id, so re-submitting the same call is a no-op rather
  // than a duplicate transcription. Object storage keys are idempotent too, so
  // a retried upload overwrites instead of accumulating.
  const job = await callQueue.add('process-call', data, { jobId: data.call_id });
  return job.id ?? data.call_id;
}

export async function queueDepth(): Promise<{ waiting: number; active: number; failed: number; workers: number }> {
  const [waiting, active, failed, workers] = await Promise.all([
    callQueue.getWaitingCount(),
    callQueue.getActiveCount(),
    callQueue.getFailedCount(),
    callQueue.getWorkersCount(),
  ]);
  return { waiting, active, failed, workers };
}
