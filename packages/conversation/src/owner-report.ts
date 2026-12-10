/**
 * Owner-report commentary.
 *
 * The NUMBERS in an owner report are computed deterministically by the worker.
 * This module owns only the short paragraph an agent would otherwise write by
 * hand, and it is the only part that costs money, so it is bounded three ways:
 *   1. `maxTokens` caps the completion.
 *   2. `OWNER_REPORT_MAX_COST_USD` rejects a call that came back more expensive
 *      than one report is worth (the money is already spent, but we refuse to
 *      keep or resend the output, and the sweep counts it against its budget).
 *   3. The caller enforces a per-run budget across listings.
 * A failure NEVER fails the report: the commentary is simply absent.
 */
import type { LlmClient } from './llm-client';

export const OWNER_REPORT_MAX_TOKENS = 260;
/** One report may not cost more than this. Roughly 20 reports per US dollar. */
export const OWNER_REPORT_MAX_COST_USD = 0.01;
const MAX_COMMENTARY_CHARS = 900;

export interface OwnerReportStats {
  listingLabel: string;
  views: number;
  enquiries: number;
  answeredByAssistant: number;
  viewingsBooked: number;
  /** Already-localized human label for the week, e.g. "13 to 19 July". */
  periodLabel: string;
}

/**
 * Strip the dashes the repo bans in any copy a human reads (an LLM emits them
 * constantly), collapse whitespace and cap the length. Null when nothing is
 * left, so the caller stores NULL rather than an empty paragraph.
 */
export function sanitizeOwnerCommentary(raw: string): string | null {
  const cleaned = raw
    .replace(/\s*[—–]\s*/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length > MAX_COMMENTARY_CHARS
    ? cleaned.slice(0, MAX_COMMENTARY_CHARS).trimEnd()
    : cleaned;
}

export function buildOwnerReportPrompt(
  stats: OwnerReportStats,
  locale: string,
): { system: string; user: string } {
  const system = [
    `You write a two sentence progress note for a property owner, in ${locale}.`,
    'You are writing AS THE LISTING AGENT, in the first person plural.',
    'Use only the numbers you are given. Never invent a number, a comparison to',
    'the market, a price opinion, or a promise about when the property will sell.',
    'No greeting, no signature, no bullet points, no dash characters.',
  ].join(' ');
  const user = [
    `Property: ${stats.listingLabel}`,
    `Week: ${stats.periodLabel}`,
    `Listing page views: ${stats.views}`,
    `Enquiries received: ${stats.enquiries}`,
    `Enquiries answered by the assistant: ${stats.answeredByAssistant}`,
    `Viewings booked: ${stats.viewingsBooked}`,
  ].join('\n');
  return { system, user };
}

export type OwnerCommentaryReason = 'llm_failed' | 'empty' | 'over_budget' | 'no_model';

export interface OwnerCommentaryResult {
  commentary: string | null;
  costUsd: number;
  reason?: OwnerCommentaryReason;
}

export async function generateOwnerReportCommentary(
  llm: LlmClient | null | undefined,
  args: { stats: OwnerReportStats; locale: string },
): Promise<OwnerCommentaryResult> {
  if (!llm) {
    return { commentary: null, costUsd: 0, reason: 'no_model' };
  }
  const prompt = buildOwnerReportPrompt(args.stats, args.locale);
  let result;
  try {
    result = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.4,
      maxTokens: OWNER_REPORT_MAX_TOKENS,
    });
  } catch (err) {
    console.error('[owner-report] commentary generation failed', err);
    return { commentary: null, costUsd: 0, reason: 'llm_failed' };
  }
  if (result.costUsd > OWNER_REPORT_MAX_COST_USD) {
    console.warn(
      `[owner-report] discarding commentary: cost ${result.costUsd} exceeds ${OWNER_REPORT_MAX_COST_USD}`,
    );
    return { commentary: null, costUsd: result.costUsd, reason: 'over_budget' };
  }
  const commentary = sanitizeOwnerCommentary(result.text);
  return commentary === null
    ? { commentary: null, costUsd: result.costUsd, reason: 'empty' }
    : { commentary, costUsd: result.costUsd };
}
