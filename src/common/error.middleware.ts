import type { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';
import { config } from '@/config';
import { NotFoundError, PipelineError, ServiceUnavailableError, ValidationError } from './errors';
import { logger } from './logger';

/**
 * One place where an error becomes an HTTP response, so every route returns the
 * same envelope and no stack trace ever reaches a client.
 */
export function errorMiddleware(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof ValidationError) {
    res.status(400).json({ error: error.message, details: error.details });
    return;
  }

  if (error instanceof NotFoundError) {
    res.status(404).json({ error: error.message });
    return;
  }

  if (error instanceof ServiceUnavailableError) {
    res.status(503).json({ error: error.message });
    return;
  }

  if (error instanceof MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? 'Audio file exceeds the maximum accepted size'
      : `Upload failed: ${error.code}`;
    res.status(413).json({ error: message });
    return;
  }

  if (error instanceof PipelineError) {
    res.status(500).json({ error: 'Processing failed', stage: error.stage });
    return;
  }

  logger.error({ err: error }, 'unhandled error');
  res.status(500).json({
    error: 'Internal server error',
    ...(config.isProduction ? {} : { detail: error instanceof Error ? error.message : String(error) }),
  });
}

export function notFoundMiddleware(req: Request, res: Response): void {
  res.status(404).json({ error: `No route for ${req.method} ${req.path}` });
}
