import { callsPaths, callsSchemas } from '@/modules/calls/calls.swagger';

/**
 * The assembled OpenAPI document. Each module owns the description of its own
 * routes; this file only stitches them together with the app-level pieces.
 */
export const openapiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Call Intelligence Engine',
    version: '1.0.0',
    description:
      'AI-powered call QA and metadata extraction. Submit a call recording, '
      + 'poll its status, and fetch the timestamped Agent/Customer transcript '
      + 'with extracted metadata as structured JSON.',
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    ...callsPaths,
    '/health': {
      get: {
        tags: ['Operations'],
        summary: 'Readiness plus queue, worker and database state',
        // The health endpoint lives at the app root, not under /api/v1.
        servers: [{ url: '/' }],
        responses: {
          200: {
            description: 'All dependencies reachable',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                    queue: {
                      type: 'object',
                      properties: {
                        waiting: { type: 'integer' },
                        active: { type: 'integer' },
                        failed: { type: 'integer' },
                        workers: { type: 'integer' },
                      },
                    },
                    database: { type: 'string', example: 'ok' },
                  },
                },
              },
            },
          },
          503: { description: 'Queue or database unreachable' },
        },
      },
    },
  },
  components: { schemas: callsSchemas },
};
