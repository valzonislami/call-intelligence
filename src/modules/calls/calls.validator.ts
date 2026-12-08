import Joi from 'joi';
import { getCountries } from 'libphonenumber-js';
import { ValidationError } from '@/common/errors';

const PHONE_COUNTRY_CODES = getCountries();

/**
 * Metadata arrives as a JSON string in a multipart form, because the audio file
 * shares the request. It is parsed and validated before anything is queued.
 */
export const submitCallSchema = Joi.object({
  call_id: Joi.string().pattern(/^[A-Za-z0-9_-]{1,64}$/).required()
    .messages({ 'string.pattern.base': 'call_id may contain only letters, numbers, hyphen and underscore' }),
  ani: Joi.string().pattern(/^[+0-9()\-\s]{7,20}$/).optional(),
  agent_id: Joi.string().max(64).optional(),
  agent_name: Joi.string().max(120).optional(),
  customer_name: Joi.string().max(120).optional(),
  country_code: Joi.string().uppercase().valid(...PHONE_COUNTRY_CODES).default('US')
    .messages({ 'any.only': 'country_code must be a supported ISO country code, e.g. "US"' }),
  // Defaulted here so every job carries an explicit language; English routes
  // to the fast English model, anything else to the multilingual one.
  language: Joi.string().pattern(/^[a-z]{2}$/).default('en')
    .messages({ 'string.pattern.base': 'language must be a two-letter ISO code, e.g. "en"' }),
});

export const callIdParamSchema = Joi.object({
  callId: Joi.string().pattern(/^[A-Za-z0-9_-]{1,64}$/).required(),
});

export function parseMetadata(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;

  try {
    return JSON.parse(String(raw)) as Record<string, unknown>;
  } catch {
    throw new ValidationError('metadata must be valid JSON');
  }
}
