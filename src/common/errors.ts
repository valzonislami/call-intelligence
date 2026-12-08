/**
 * A pipeline stage either produces its output or throws one of these. The
 * `retryable` flag is what the queue reads to decide between another attempt and
 * the dead-letter path: a corrupt audio file will never succeed, a timed-out
 * model call very likely will.
 */
export class PipelineError extends Error {
  public readonly stage: string;
  public readonly retryable: boolean;
  public override readonly cause?: unknown;

  constructor(stage: string, message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message);
    this.name = 'PipelineError';
    this.stage = stage;
    this.retryable = options.retryable ?? false;
    this.cause = options.cause;
  }
}

export class NotFoundError extends Error {
  constructor(resource: string, id: string) {
    super(`${resource} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  public readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

export class ServiceUnavailableError extends Error {
  public override readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ServiceUnavailableError';
    this.cause = cause;
  }
}

export function isRetryable(error: unknown): boolean {
  return error instanceof PipelineError && error.retryable;
}
