/**
 * Phase 7 (Gap B) — command-channel RETURN path translation.
 *
 * When the agent answers a buyer escalation in plain language on their
 * personal command channel ("decile que sí, 3% solo en efectivo"), Realtor
 * relays that reply onto the buyer's own thread. The buyer may be chatting in
 * a different language than the one the agent typed, so we translate the
 * agent's words into the buyer's detected locale BEFORE relaying.
 *
 * Design notes:
 *  - Pure + dependency-injected: takes an `LlmClient` (the SAME client the
 *    buyer-facing AI uses — OpenRouter/Gemini in prod, Fake in tests) and
 *    reuses `detectLocale`, so the engine stays free of any provider coupling.
 *  - Near no-op when the agent already wrote in the buyer's language: we
 *    detect the agent-reply locale and, if it already matches the target,
 *    short-circuit WITHOUT an LLM round-trip and return the text verbatim.
 *  - Fail-safe: if the LLM call throws or returns empty, we fall back to the
 *    agent's ORIGINAL text and set `translationFailed: true` so the engine can
 *    flag the outbound row and notify the agent (H8/5.2). A relay in the
 *    agent's language is always better than dropping the reply on the floor.
 *
 * This mirrors the buyer-facing handler's locale handling so a Spanish agent
 * answering an English buyer (or vice-versa) lands in the buyer's language.
 */
import { detectLocale, type ChatLocale } from './detect-locale';
import type { LlmClient } from './llm-client';

const LANGUAGE_NAME: Record<ChatLocale, string> = {
  es: 'Spanish (Argentina)',
  pt: 'Brazilian Portuguese',
  en: 'English',
};

export interface TranslateAgentReplyInput {
  /** The agent's plain-language reply, as typed on the command channel. */
  agentReply: string;
  /** The buyer's detected locale — the target language for the relay. */
  buyerLocale: ChatLocale;
  /** Same LLM client the buyer-facing AI uses (optional: skips translation when omitted). */
  llm?: LlmClient | null;
  /**
   * Optional recent buyer turns. When the agent reply is too short to detect
   * a language from on its own (e.g. "sí" / "ok"), the agent's market locale
   * is the prior — passed by the caller. We DON'T need buyer history here
   * because the target locale is already resolved upstream.
   */
  agentMarketLocale?: ChatLocale;
  /**
   * Hook for observability — called with the thrown error when the LLM
   * translation fails and we fall back to the original text. Never rethrows.
   */
  onError?: (err: unknown) => void;
}

/**
 * Result of a command-channel relay translation attempt.
 *
 * `translationFailed` is true only when a cross-locale translation was
 * attempted and the LLM failed/returned empty — callers should still send
 * `text` (fail-safe), but flag the outbound row and notify the agent.
 */
export interface TranslateAgentReplyResult {
  text: string;
  translationFailed: boolean;
}

/**
 * Translate the agent's plain-language reply into the buyer's locale.
 *
 * Returns the original text with `translationFailed: false` when:
 *  - the reply is empty/whitespace, or
 *  - the agent already wrote in the buyer's language (detected match).
 *
 * Returns the original text with `translationFailed: true` when the LLM call
 * fails or returns empty (fail-safe fallback).
 */
export async function translateAgentReply(
  input: TranslateAgentReplyInput,
): Promise<TranslateAgentReplyResult> {
  const original = input.agentReply.trim();
  if (original.length === 0) {
    return { text: input.agentReply, translationFailed: false };
  }

  // Near no-op: if the agent already wrote in the buyer's language, skip the
  // round-trip entirely. detectLocale on a short reply can be noisy, so we
  // give it the agent's market locale as the prior — if THAT already equals
  // the buyer locale we also short-circuit (the common single-market case).
  const detected = detectLocale(original, {
    priorLocale: input.agentMarketLocale,
  });
  if (detected === input.buyerLocale || !input.llm) {
    return { text: input.agentReply, translationFailed: false };
  }

  const system = [
    'You are a translation engine for a real-estate WhatsApp assistant.',
    `Translate the message below into ${LANGUAGE_NAME[input.buyerLocale]}.`,
    'Rules:',
    '- Output ONLY the translated message. No quotes, no notes, no preamble.',
    '- Preserve meaning, numbers, currency, and any property specifics exactly.',
    '- Keep the tone natural and conversational, as a real estate agent texting a buyer.',
    '- If the message is already in the target language, return it unchanged.',
    '- Do NOT add a greeting or signature that was not in the original.',
  ].join('\n');

  try {
    const out = (
      await input.llm.complete({
        system,
        user: original,
        temperature: 0,
      })
    ).text;
    const trimmed = out.trim();
    // Fail-safe: an empty completion (FakeLlmClient with no queued response,
    // or a provider hiccup) must never blank out the agent's reply — but it
    // IS a translation failure the agent needs to know about.
    if (trimmed.length === 0) {
      return { text: input.agentReply, translationFailed: true };
    }
    return { text: trimmed, translationFailed: false };
  } catch (err) {
    input.onError?.(err);
    return { text: input.agentReply, translationFailed: true };
  }
}
