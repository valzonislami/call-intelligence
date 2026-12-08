import { describe, expect, it } from 'vitest';
import { isTransientSchemaCompilationError } from './llm';

describe('transient schema compilation errors', () => {
  it.each([
    'Grammar compilation timed out',
    'JSON schema preparation exceeded its time limit',
    'Output schema service is temporarily unavailable; try again',
  ])('recognizes reworded transient failures: %s', (message) => {
    expect(isTransientSchemaCompilationError({ status: 400, message })).toBe(true);
  });

  it('does not retry a permanently invalid schema', () => {
    expect(isTransientSchemaCompilationError({ status: 400, message: 'JSON schema is invalid' })).toBe(false);
  });

  it('does not reinterpret an authentication status as transient', () => {
    expect(isTransientSchemaCompilationError({
      status: 401,
      message: 'JSON schema service temporarily unavailable',
    })).toBe(false);
  });
});
