import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import express, { type Express } from 'express';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import swaggerUi from 'swagger-ui-express';
import { config } from '@/config';
import { openapiDocument } from '@/docs/openapi';
import { prisma } from '@/common/prisma';
import { errorMiddleware, notFoundMiddleware } from '@/common/error.middleware';
import { callsRouter } from '@/modules/calls';
import { callQueue, queueDepth } from '@/queue/call.queue';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function createApp(): Express {
  const app = express();

  app.use(express.json({ limit: '1mb' }));

  /**
   * Permissive CORS, for development only.
   *
   * The demo page is served from this same origin, so it does not need this.
   * It exists for the case where the HTML file is opened directly from disk,
   * where every request would otherwise be blocked as cross-origin with no
   * explanation beyond "Failed to fetch". A deployment would replace this with
   * an allow-list of known origins.
   */
  if (!config.isProduction) {
    app.use((_req, res, next) => {
      res.header('Access-Control-Allow-Origin', '*');
      res.header('Access-Control-Allow-Headers', 'Content-Type');
      res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      next();
    });
    app.options(/.*/, (_req, res) => { res.sendStatus(204); });
  }

  // A single static page for inspecting results by hand. The deliverable is the
  // API; this exists so a call can be reviewed without curl.
  app.use(express.static(join(projectRoot, 'public')));

  /**
   * Readiness plus queue, worker and database state, so a deployment cannot
   * report healthy while accepted calls have no consumer.
   *
   * Each dependency check is raced against a timeout. Redis clients retry a
   * refused connection indefinitely rather than failing, so without this a
   * health endpoint hangs forever when Redis is down — the one moment it most
   * needs to answer.
   */
  app.get('/health', async (_req, res) => {
    const withTimeout = async <T>(check: Promise<T>, ms = 2000): Promise<T | null> =>
      Promise.race([check, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))])
        .catch(() => null);

    const [queue, database] = await Promise.all([
      withTimeout(queueDepth()),
      withTimeout(prisma.$queryRaw`SELECT 1`.then(() => true)),
    ]);

    const healthy = queue !== null && queue.workers > 0 && database !== null;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      queue,
      database: database ? 'ok' : 'unreachable',
    });
  });

  /**
   * Queue dashboard: jobs, attempts, failures and timings, live.
   *
   * Useful when a long recording is processing — the job is visible in
   * `active` with its attempt count rather than being a spinner in the UI.
   * The synthetic-data demo can opt in. Production leaves it disabled unless
   * an authenticated operations boundary is provided in front of the app.
   */
  if (config.enableQueueDashboard) {
    const boardAdapter = new ExpressAdapter();
    boardAdapter.setBasePath('/admin/queues');
    createBullBoard({ queues: [new BullMQAdapter(callQueue)], serverAdapter: boardAdapter });
    app.use('/admin/queues', boardAdapter.getRouter());
  }

  // Interactive API documentation. The document is written by hand next to the
  // routes it describes (calls.swagger.ts), so it stays exact.
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDocument, {
    customSiteTitle: 'Call Intelligence Engine API',
  }));

  app.use('/api/v1', callsRouter);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
