import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/common/errors';
import { parseMetadata, submitCallSchema } from './calls.validator';

describe('call metadata validation', () => {
  it('treats malformed JSON as a client validation error', () => {
    expect(() => parseMetadata('{bad')).toThrow(ValidationError);
  });

  it('normalizes defaults used by the worker', () => {
    const { value, error } = submitCallSchema.validate({ call_id: 'call_123' });
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ call_id: 'call_123', language: 'en', country_code: 'US' });
  });

  it('rejects storage-unsafe call ids', () => {
    const { error } = submitCallSchema.validate({ call_id: '../customer-audio' });
    expect(error).toBeDefined();
  });

  it('accepts and normalizes a supported phone country code', () => {
    const { error, value } = submitCallSchema.validate({ call_id: 'call_123', country_code: 'gb' });

    expect(error).toBeUndefined();
    expect(value.country_code).toBe('GB');
  });

  it('rejects an unsupported two-letter country code', () => {
    const { error } = submitCallSchema.validate({ call_id: 'call_123', country_code: 'ZZ' });

    expect(error?.message).toContain('country_code must be a supported ISO country code');
  });
});
