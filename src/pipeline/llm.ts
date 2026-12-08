import Anthropic from '@anthropic-ai/sdk';
import { config } from '@/config';
import { PipelineError } from '@/common/errors';

let client: Anthropic | null = null;

function getClient(): Anthropic {
  if (!config.anthropic.apiKey) {
    throw new PipelineError('llm', 'ANTHROPIC_API_KEY is not configured');
  }
  client ??= new Anthropic({ apiKey: config.anthropic.apiKey });
  return client;
}

function isTransientModelError(error: unknown): boolean {
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : null;
  if (status !== null && Number.isFinite(status)) {
    return status === 408 || status === 409 || status === 429 || status >= 500;
  }
  // Connection resets and timeouts may not carry an HTTP status.
  return true;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  try {
    return `${message} ${JSON.stringify(error)}`;
  } catch {
    return message;
  }
}

/** Anthropic occasionally returns a transient schema/grammar build failure as 400. */
export function isTransientSchemaCompilationError(error: unknown): boolean {
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : null;
  if (status !== null && Number.isFinite(status) && status !== 400) return false;

  const text = errorText(error);
  const concernsSchema = /\b(?:grammar|json schema|output schema)\b/i.test(text);
  const describesTransientFailure = /\b(?:tim(?:e|ed)[ -]?out|time limit|temporar(?:y|ily)|try again|unavailable|overload(?:ed)?|capacity)\b/i.test(text)
    || /\bexceed(?:ed|s)?\b.{0,40}\btime\b/i.test(text);
  return concernsSchema && describesTransientFailure;
}

/**
 * One place where the model is called, so every LLM stage gets the same
 * treatment: a strict output schema, refusal handling, and JSON that is
 * validated by the API rather than parsed hopefully on our side.
 */
export async function completeJson<T>(params: {
  stage: string;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
  /** Per-stage override; defaults to the extraction model. */
  model?: string;
  /** Turn off reasoning for stages that are pure pattern-matching. */
  disableThinking?: boolean;
}): Promise<T> {
  const request = {
    model: params.model ?? config.anthropic.model,
    max_tokens: params.maxTokens ?? 2048,
    system: params.system,
    output_config: { format: { type: 'json_schema' as const, schema: params.schema } },
    // Current models think by default, and `max_tokens` caps thinking *and*
    // response text together — so a mechanical classification with a tight
    // budget can spend the entire allowance reasoning and return nothing.
    // Stages that are pure pattern-matching opt out; judgement stages leave it on.
    ...(params.disableThinking ? { thinking: { type: 'disabled' as const } } : {}),
    messages: [{ role: 'user' as const, content: params.prompt }],
  };

  // The API occasionally fails schema compilation with a transient 400
  // ("Grammar compilation timed out"). The SDK rightly never retries 400s, but
  // this one is not the caller's fault — and without a retry here, one such
  // blip fails the whole job and re-does minutes of finished transcription to
  // re-roll a two-second API call. Three attempts with a short pause absorb it.
  let response: Anthropic.Message | null = null;
  let lastError: unknown;
  for (let attempt = 0; attempt < 3 && !response; attempt += 1) {
    try {
      response = await getClient().messages.create(request);
    } catch (error) {
      lastError = error;
      if (error instanceof PipelineError) throw error;
      const transient = isTransientSchemaCompilationError(error);
      if (!transient) {
        throw new PipelineError(params.stage, 'Model request failed', {
          retryable: isTransientModelError(error),
          cause: error,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  if (!response) {
    throw new PipelineError(params.stage, 'Model request failed', { retryable: true, cause: lastError });
  }

  if (response.stop_reason === 'refusal') {
    throw new PipelineError(params.stage, 'Model declined the request');
  }

  const block = response.content.find((b) => b.type === 'text');
  if (!block || block.type !== 'text') {
    throw new PipelineError(
      params.stage,
      `Model returned no text (stop_reason: ${response.stop_reason ?? 'unknown'})`,
      { retryable: true },
    );
  }

  try {
    return JSON.parse(block.text) as T;
  } catch (error) {
    throw new PipelineError(params.stage, 'Model returned invalid JSON', { retryable: true, cause: error });
  }
}
