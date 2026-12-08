import { logger } from "@/common/logger";
import { fromTimestamp } from "@/common/time";
import {
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";
import type {
  CallMetadata,
  ExtractedMetadata,
  TranscriptTurn,
} from "@/common/types";
import { completeJson } from "./llm";

const ENTITY_SCHEMA = {
  type: "object",
  properties: {
    agent_name: {
      type: ["string", "null"],
      description: "Full name of the insurance agent, as spoken.",
    },
    customer_name: {
      type: ["string", "null"],
      description: "Full name of the customer, as spoken.",
    },
    customer_phone_number: {
      type: ["string", "null"],
      description: "Phone number spoken in the call, digits only.",
    },
  },
  required: ["agent_name", "customer_name", "customer_phone_number"],
  additionalProperties: false,
} as const;

const SYSTEM = `You extract identity details from life insurance sales call transcripts.

The agent introduces themselves near the start, for example "my name is Avery
Lane from the example service desk".

The customer's name appears in any of three ways, all of which count as evidence:
- a verification question, "am I speaking with Riley Reed?"
- the customer introducing themselves, "this is Riley Reed"
- the agent addressing them directly, "Robin, let me ask you..."

A name used in direct address is reliable evidence. Do not discard it merely
because it appears once.

Only a first name is still a name: return it. Return the name as spoken, without
inventing a surname.

Never guess a name from a similar sounding word, and never invent a phone
number. If a value genuinely never appears, return null.`;

// Normalises spoken numbers into E.164 using call country context.
// Handles inconsistent ASR formatting and validates national/international form.
export function normalizePhone(
  raw: string | null,
  countryCode = "US",
): string | null {
  if (!raw) return null;
  try {
    const parsed = parsePhoneNumberFromString(
      raw,
      countryCode.toUpperCase() as CountryCode,
    );
    return parsed?.isPossible() ? parsed.number : null;
  } catch {
    return null;
  }
}

// Opening and closing turns carry identity details; middle turns are scanned for callback evidence and corrections.
const NAME_CUE =
  /\b(?:my name is|name is|speaking (?:with|to)|am i speaking (?:with|to)|call me)\b/i;
// Treat "This is" as an introduction only when followed by a short name-like phrase.
const SELF_INTRODUCTION_CUE =
  /\bthis is\s+(?!(?:a|an|the|this|that|my|your|our|policy|call|number)\b)[a-z][a-z'-]{1,30}(?:\s+[a-z][a-z'-]{1,30}){0,2}(?=\s*(?:from|calling|speaking|[,.!?]|$))/i;
const PHONE_CUE =
  /\b(?:(?:callback|phone|telephone|contact|best) number|reach (?:me|you) at|my (?:phone|number) is)\b/i;
const SPOKEN_DIGITS =
  /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,.-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){4,}\b/i;
// Seven or more digits in a phone-like span; counting every digit in a turn can treat prose such as "sections 1, 2, 3 ..." as a phone number.
const WRITTEN_PHONE = /(?:^|[^\d])(?:\+?\d[\s().-]*){7,15}(?!\d)/;
const MAX_MIDDLE_EVIDENCE_TURNS = 12;

function identityEvidencePriority(text: string): number {
  if (WRITTEN_PHONE.test(text)) return 3;
  if (PHONE_CUE.test(text) || SPOKEN_DIGITS.test(text)) return 2;
  if (NAME_CUE.test(text) || SELF_INTRODUCTION_CUE.test(text)) return 1;
  return 0;
}

// Selects opening/closing turns and nearby evidence to keep prompts concise.
export function selectIdentityTurns(
  transcript: TranscriptTurn[],
  headSeconds = 240,
  tailSeconds = 120,
): TranscriptTurn[] {
  if (transcript.length === 0) return [];

  const endOfCall = fromTimestamp(
    transcript[transcript.length - 1]?.end_time ?? "00:00:00",
  );
  const tailStart = Math.max(headSeconds, endOfCall - tailSeconds);
  const selected = new Set<number>();
  const middleEvidence: Array<{ index: number; priority: number }> = [];

  for (let index = 0; index < transcript.length; index += 1) {
    const turn = transcript[index];
    if (!turn) continue;
    const start = fromTimestamp(turn.start_time);
    const inFixedWindow = start < headSeconds || start >= tailStart;
    if (inFixedWindow) selected.add(index);

    const priority = inFixedWindow ? 0 : identityEvidencePriority(turn.text);
    if (priority > 0) middleEvidence.push({ index, priority });
  }

  // Phone-like evidence wins when transcripts contain generic phrases like "this is" and the hard cap keeps prompt size predictable.
  middleEvidence
    .sort((a, b) => b.priority - a.priority || a.index - b.index)
    .slice(0, MAX_MIDDLE_EVIDENCE_TURNS)
    .forEach(({ index }) => {
      selected.add(index);
      if (index > 0) selected.add(index - 1);
      if (index + 1 < transcript.length) selected.add(index + 1);
    });

  return [...selected]
    .sort((a, b) => a - b)
    .map((index) => transcript[index] as TranscriptTurn);
}

function identityWindow(transcript: TranscriptTurn[]): string {
  const turns = selectIdentityTurns(transcript);

  return turns
    .map((turn) => `[${turn.start_time}] ${turn.speaker}: ${turn.text}`)
    .join("\n");
}

export async function extractEntities(
  transcript: TranscriptTurn[],
  metadata: CallMetadata,
): Promise<ExtractedMetadata> {
  let spoken: ExtractedMetadata = {
    agent_name: null,
    customer_name: null,
    customer_phone_number: null,
  };

  if (transcript.length > 0) {
    try {
      const result = await completeJson<ExtractedMetadata>({
        stage: "extract",
        system: SYSTEM,
        schema: ENTITY_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: 1024,
        prompt: `Transcript:\n${identityWindow(transcript)}`,
      });
      spoken = {
        agent_name: result.agent_name?.trim() || null,
        customer_name: result.customer_name?.trim() || null,
        customer_phone_number: normalizePhone(
          result.customer_phone_number,
          metadata.country_code,
        ),
      };
    } catch (error) {
      logger.warn(
        { err: error },
        "entity extraction failed, falling back to metadata only",
      );
    }
  }

  return {
    agent_name: metadata.agent_name ?? spoken.agent_name,
    customer_name: metadata.customer_name ?? spoken.customer_name,
    customer_phone_number:
      normalizePhone(metadata.ani ?? null, metadata.country_code) ??
      spoken.customer_phone_number,
  };
}
