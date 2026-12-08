import { config } from '@/config';
import { logger } from '@/common/logger';
import { startWorker } from '@/queue/call.worker';
import { redis } from '@/queue/connection';

/**
 * Worker entry point.
 *
 * The same image runs as either the API or the worker, selected by
 * STARTUP_ROLE. One artefact to build, one to deploy, and the two roles scale
 * independently: transcription is heavy and bursty, HTTP is neither.
 */
const worker = startWorker();

logger.info({ concurrency: config.workerConcurrency }, 'worker started');

/**
 * Wait for in-flight jobs before exiting. A transcription killed mid-flight
 * would be retried from the beginning, wasting minutes of work.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'draining worker');
  await worker.close();
  await redis.quit().catch(() => {});
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});
