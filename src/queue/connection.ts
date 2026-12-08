import IORedis from 'ioredis';
import { config } from '@/config';

/**
 * One Redis connection shared by the queue, the worker and the record store.
 *
 * `maxRetriesPerRequest: null` is required by BullMQ: its blocking commands must
 * not be aborted by the client's own retry logic.
 */
export const redis = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

export const QUEUE_NAME = 'call-processing';
