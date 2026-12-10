import { z } from 'zod';
import type { HistoryEntry } from './build-prompt';
import type { LlmClient } from './llm-client';

const E164_RE = /^\+[1-9]\d{7,14}$/;

const schema = z.object({
  name: z.string().trim().min(1).max(120).nullable(),
  phone: z.string().trim().nullable(),
});

export interface ExtractContactInput {
  history: HistoryEntry[];
  llm: LlmClient;
  /** ISO-3166 alpha-2 hint for normalizing local-format numbers (e.g. 'AR'). */
  defaultCountry?: string;
  /**
   * Upper bound on the completion. The extractor returns a tiny JSON object
   * ({name, phone}), so a small cap (≈128) is plenty and bounds spend even on a
   * long transcript. Defaults to 128 when omitted. Callers SHOULD also run this
   * on a CHEAP model (Flash) — extraction never needs the Pro tier.
   */
  maxTokens?: number;
}

export interface ExtractedContact {
  name: string | null;
  phoneE164: string | null;
}

/**
 * Pulls the buyer's self-stated name and phone from a web-chat transcript.
 * Distinct from extractLeadPreferences (budget/beds/etc.) — identification
 * needs a focused extractor that normalizes phones to E.164 and never guesses.
 *
 * Failure-soft by design: an LLM error or unparseable response resolves to
 * nulls rather than rejecting, so a flaky extraction never blocks the chat
 * turn that triggered it.
 */
export async function extractContact(
  input: ExtractContactInput,
): Promise<ExtractedContact> {
  if (input.history.length === 0) return { name: null, phoneE164: null };
  const transcript = input.history
    .map((h) => `${h.who === 'buyer' ? 'BUYER' : 'ASSISTANT'}: ${h.text}`)
    .join('\n');
  const system = [
    "Extract the buyer's SELF-STATED contact details from a chat transcript.",
    'Return JSON only: {"name": string|null, "phone": string|null}.',
    'name: only if the buyer stated their own name. Never invent one.',
    `phone: only if the buyer shared a phone/WhatsApp number. Normalize to E.164 (+ country code${
      input.defaultCountry
        ? `; assume ${input.defaultCountry} when the buyer gave a local-format number`
        : ''
    }). null when absent or ambiguous.`,
  ].join('\n');
  let raw: string;
  try {
    raw = (
      await input.llm.complete({
        system,
        user: transcript,
        temperature: 0,
        maxTokens: input.maxTokens ?? 128,
      })
    ).text;
  } catch {
    return { name: null, phoneE164: null };
  }
  const fenced = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fenced);
  } catch {
    return { name: null, phoneE164: null };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { name: null, phoneE164: null };
  }
  const obj = parsed as Record<string, unknown>;

  // Validate name and phone independently — an empty-string name from the LLM
  // must not prevent a valid phone from being returned, and vice versa.
  let name: string | null = null;
  try {
    const n = schema.shape.name.parse(obj.name);
    name = n ?? null;
  } catch {
    name = null;
  }

  let phoneE164: string | null = null;
  try {
    const p = schema.shape.phone.parse(obj.phone);
    phoneE164 = p && E164_RE.test(p) ? p : null;
  } catch {
    phoneE164 = null;
  }

  // Anti-hallucination: a format-valid number the buyer never actually typed
  // must not promote the chat to a (wrong-number) lead. Require the subscriber
  // digits (the trailing part the buyer types; country/area codes may be added
  // during E.164 normalization) to appear in the buyer-authored turns.
  if (phoneE164) {
    const buyerDigits = input.history
      .filter((h) => h.who === 'buyer')
      .map((h) => h.text)
      .join(' ')
      .replace(/\D/g, '');
    const subscriber = phoneE164.replace(/\D/g, '').slice(-7);
    if (!subscriber || !buyerDigits.includes(subscriber)) {
      phoneE164 = null;
    }
  }

  return { name, phoneE164 };
}
