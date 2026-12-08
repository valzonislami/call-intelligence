import pino from 'pino';
import { config } from '@/config';

export const logger = pino({
  level: config.logLevel,
  base: { role: config.startupRole },
  transport: config.isProduction
    ? undefined
    : { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } },
});

/** Child logger bound to one call, so every line of a job is greppable by call_id. */
export function callLogger(callId: string): pino.Logger {
  return logger.child({ call_id: callId });
}
