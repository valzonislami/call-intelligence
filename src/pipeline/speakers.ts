import { logger } from '@/common/logger';
import { toTimestamp } from '@/common/time';
import type { CallMetadata, RoleMapping, Segment, Speaker, TranscriptTurn } from '@/common/types';
import { completeJson } from './llm';

/** Diarization gives anonymous labels; only the conversation says who is who. */
const ROLE_SCHEMA = {
  type: 'object',
  properties: {
    agent_speaker_id: { type: ['string', 'null'] },
    customer_speaker_id: { type: ['string', 'null'] },
    confidence: { type: 'string', enum: ['high', 'low'] },
    reasoning: { type: 'string' },
  },
  required: ['agent_speaker_id', 'customer_speaker_id', 'confidence', 'reasoning'],
  additionalProperties: false,
} as const;

const SYSTEM = `You label speakers in life insurance sales calls.

The agent works for the insurance company. They introduce themselves and the
company, ask qualifying questions, quote prices, and drive the conversation
forward. The customer answers questions, gives personal details, and raises
objections about price or suitability.

Transcripts are machine generated and contain recognition errors. Judge by the
role each speaker plays in the conversation, not by exact wording.`;

/**
 * Only the opening and closing of the call are sent to the model.
 *
 * Sales calls identify both parties in the first minute — but an opening can
 * be soft (a transfer, a callback, a customer who launches straight into
 * their problem) and then whoever talks most reads as the one running the
 * call. The closing is the corrective: "is there anything else I can help you
 * with today" is said by agents essentially without exception. Two windows
 * cost pennies more than one and disagree far less often than either alone.
 */
function window(segments: Segment[], predicate: (s: Segment) => boolean): string {
  return segments
    .filter(predicate)
    .map((segment) => `[${segment.speaker_id}] ${segment.text}`)
    .join('\n');
}

function opening(segments: Segment[], windowSeconds = 120): string {
  return window(segments, (s) => s.start < windowSeconds);
}

function closing(segments: Segment[], windowSeconds = 120): string {
  const last = segments[segments.length - 1];
  if (!last) return '';
  const from = Math.max(last.end - windowSeconds, 120);
  return window(segments, (s) => s.start >= from);
}

function rosterHints(metadata?: CallMetadata): string {
  const hints: string[] = [];
  if (metadata?.agent_name) hints.push(`the agent's name is ${metadata.agent_name}`);
  if (metadata?.customer_name) hints.push(`the customer's name is ${metadata.customer_name}`);
  return hints.length ? `\nThe telephony system reports: ${hints.join('; ')}.\n` : '';
}

function distinctSpeakers(segments: Segment[]): string[] {
  return [...new Set(segments.map((segment) => segment.speaker_id))];
}

function guessByOrder(segments: Segment[]): RoleMapping {
  const speakers = distinctSpeakers(segments);
  return {
    agent_speaker_id: speakers[0] ?? null,
    customer_speaker_id: speakers[1] ?? null,
    confidence: 'low',
    reasoning: 'Model could not determine roles; assumed the first speaker is the agent.',
  };
}

export async function resolveRoles(segments: Segment[], metadata?: CallMetadata): Promise<RoleMapping> {
  const speakers = distinctSpeakers(segments);

  if (speakers.length === 0) {
    return { agent_speaker_id: null, customer_speaker_id: null, confidence: 'low', reasoning: 'No speech detected.' };
  }
  if (speakers.length === 1) {
    return {
      agent_speaker_id: speakers[0] ?? null,
      customer_speaker_id: null,
      confidence: 'low',
      reasoning: 'Only one speaker was detected in the recording.',
    };
  }

  try {
    const mapping = await completeJson<RoleMapping>({
      stage: 'speakers',
      system: SYSTEM,
      schema: ROLE_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: 1024,
      prompt:
        `Speaker labels present in this call: ${speakers.join(', ')}\n` +
        rosterHints(metadata) +
        `\nOpening of the call:\n${opening(segments)}\n\n` +
        `Closing of the call:\n${closing(segments)}\n\n` +
        'Which label is the agent and which is the customer?',
    });

    // The model must choose from labels that actually exist.
    const valid = (id: string | null): string | null => (id && speakers.includes(id) ? id : null);
    const resolved: RoleMapping = {
      agent_speaker_id: valid(mapping.agent_speaker_id),
      customer_speaker_id: valid(mapping.customer_speaker_id),
      confidence: mapping.confidence,
      reasoning: mapping.reasoning,
    };

    if (!resolved.agent_speaker_id) return guessByOrder(segments);
    return resolved;
  } catch (error) {
    logger.warn({ err: error }, 'role resolution failed, falling back to speaking order');
    return guessByOrder(segments);
  }
}

export function toTranscriptFromLabels(segments: Segment[], labels: Speaker[]): TranscriptTurn[] {
  return segments.map((segment, index) => ({
    speaker: labels[index] ?? 'Agent',
    start_time: toTimestamp(segment.start),
    end_time: toTimestamp(segment.end),
    text: segment.text,
  }));
}

export function toTranscript(segments: Segment[], mapping: RoleMapping): TranscriptTurn[] {
  return segments.map((segment) => {
    const speaker: Speaker = segment.speaker_id === mapping.agent_speaker_id ? 'Agent' : 'Customer';
    return {
      speaker,
      start_time: toTimestamp(segment.start),
      end_time: toTimestamp(segment.end),
      text: segment.text,
    };
  });
}
