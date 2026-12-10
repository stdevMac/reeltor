import { z } from 'zod';

export const ResponseSchema = z.object({
  answer: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  mustEscalate: z.boolean(),
  escalationReason: z.string().nullable(),
  sendPhotos: z.boolean().optional().default(false),
  // Portfolio picks: 1-based indexes into the OTHER ACTIVE LISTINGS block.
  // Optional with a [] default so every pre-cw-v16 fixture and every model that
  // omits the field still parses (the field is `required` in the strict JSON
  // schema, but zod stays the tolerant runtime backstop).
  suggestedListings: z.array(z.number()).optional().default([]),
});

/**
 * T1: single source of truth for the decision wire format, in standard JSON
 * Schema. OpenRouterClient sends it verbatim via `response_format:
 * { type: 'json_schema', strict: true }` (flat, no $defs/$refs — strict-mode
 * safe). It mirrors the zod `ResponseSchema` above — keep the two in sync.
 * zod stays the runtime backstop in `classifyResponse`.
 */
export const RESPONSE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: { type: ['string', 'null'] },
    confidence: { type: 'number' },
    mustEscalate: { type: 'boolean' },
    escalationReason: { type: ['string', 'null'] },
    sendPhotos: { type: 'boolean' },
    suggestedListings: { type: 'array', items: { type: 'integer' } },
  },
  required: [
    'answer',
    'confidence',
    'mustEscalate',
    'escalationReason',
    'sendPhotos',
    'suggestedListings',
  ],
  additionalProperties: false,
};

/**
 * Convert standard JSON Schema into Gemini's OpenAPI 3 subset
 * (`nullable: true` instead of `type: [.., 'null']`; no `additionalProperties`).
 * Handles flat object schemas + `array.items` only — does NOT recurse into
 * combinators (`anyOf`/`oneOf`/`$defs`). Extending the canonical schema beyond
 * that subset requires extending this converter.
 */
export function toGeminiSchema(
  node: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties') continue;
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.filter((t) => t !== 'null');
      out.type = nonNull[0] ?? 'string';
      if (v.includes('null')) out.nullable = true;
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(
        Object.entries(v as Record<string, Record<string, unknown>>).map(
          ([pk, pv]) => [pk, toGeminiSchema(pv)],
        ),
      );
      continue;
    }
    if (k === 'items' && v && typeof v === 'object' && !Array.isArray(v)) {
      out.items = toGeminiSchema(v as Record<string, unknown>);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Gemini-format variant, derived — kept for GeminiClient + back-compat. */
export const GEMINI_RESPONSE_SCHEMA: Record<string, unknown> =
  toGeminiSchema(RESPONSE_JSON_SCHEMA);

export type ClassifiedResponse = z.infer<typeof ResponseSchema>;

export class MalformedLlmResponse extends Error {
  constructor(
    message: string,
    public readonly raw: string,
  ) {
    super(message);
    this.name = 'MalformedLlmResponse';
  }
}

function extractLeadingJsonObject(text: string): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!started) {
      if (/\s/.test(ch ?? '')) continue;
      if (ch !== '{') return null;
      started = true;
      depth = 1;
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(0, i + 1);
    }
  }
  return null;
}

function repairMissingFinalObjectBrace(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || trimmed.endsWith('}')) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of trimmed) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') depth--;
  }
  if (inString || depth !== 1) return null;
  if (/[,:]$/.test(trimmed)) return null;
  return `${trimmed}}`;
}

export function classifyResponse(raw: string): ClassifiedResponse {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const leadingJson = extractLeadingJsonObject(trimmed);
    if (leadingJson) {
      try {
        parsed = JSON.parse(leadingJson);
      } catch {
        throw new MalformedLlmResponse(
          `invalid JSON: ${(err as Error).message}`,
          raw,
        );
      }
    } else {
      const repaired = repairMissingFinalObjectBrace(trimmed);
      if (repaired) {
        try {
          parsed = JSON.parse(repaired);
        } catch {
          throw new MalformedLlmResponse(
            `invalid JSON: ${(err as Error).message}`,
            raw,
          );
        }
      } else {
        throw new MalformedLlmResponse(
          `invalid JSON: ${(err as Error).message}`,
          raw,
        );
      }
    }
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    !('escalationReason' in parsed) &&
    'escalateReason' in parsed
  ) {
    parsed = {
      ...(parsed as Record<string, unknown>),
      escalationReason: (parsed as Record<string, unknown>).escalateReason,
    };
  }
  const result = ResponseSchema.safeParse(parsed);
  if (!result.success) {
    throw new MalformedLlmResponse(
      `schema mismatch: ${result.error.message}`,
      raw,
    );
  }
  return result.data;
}
