import { createApp } from './app';
import { config } from '@/config';
import { logger } from '@/common/logger';
import { prisma } from '@/common/prisma';
import { redis } from '@/queue/connection';

const server = createApp().listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, 'api listening');
});

// Without this, a port clash surfaces as an unhandled 'error' event and a wall
// of stack trace. The cause is nearly always a previous instance still running.
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    logger.fatal(
      { port: config.port },
      `Port ${config.port} is already in use. Stop the other process ` +
      `(lsof -ti:${config.port} | xargs kill) or set PORT to something else.`,
    );
    process.exit(1);
  }
  logger.fatal({ err: error }, 'server error');
  process.exit(1);
});

/**
 * Drain in order on shutdown: stop accepting connections, then close Redis.
 * Reversing this drops in-flight requests that still need the queue.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down api');
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await redis.quit().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});
