import {
  advanceLeadStage,
  conversations,
  db,
  insertOutbox,
  type Lead,
} from '@reeltor/db';
import { MalformedLlmResponse } from '@reeltor/conversation';
import { and, eq } from 'drizzle-orm';
import { autoStageForExtraction } from './lead-auto-stage';
import type { LeadExtractOutcome } from './lead-extractor';

export interface LeadSideEffectDeps {
  userId: string;
  /**
   * Upsert the lead from the conversation transcript; returns the outcome, or
   * null when there's nothing to extract (no conversation / no messages yet).
   */
  extract: (buyerJid: string) => Promise<LeadExtractOutcome | null>;
  /** Compute + persist listing matches for the lead. */
  match: (userId: string, lead: Lead) => Promise<unknown>;
  /** Where to route a failure so it never breaks message handling. */
  onError?: (err: unknown) => void;
  /**
   * LE-6: observability hook fired on each failed extraction attempt
   * (attempt 1 = first fail before retry, attempt 2 = retry fail).
   */
  onExtractionBreadcrumb?: (
    buyerJid: string,
    err: unknown,
    attempt: number,
  ) => void;
  /** Retry delay after a malformed first attempt (default 500ms; tests pass 0). */
  retryDelayMs?: number;
}

const DEFAULT_RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * After a buyer message, refresh the lead and (if a lead resulted) recompute
 * its listing matches so they're ready before the agent opens the lead.
 *
 * LE-6: extraction is retried once on a MalformedLlmResponse, then any
 * failure is surfaced via onError tagged 'lead_extraction_failed' — never
 * silently swallowed and never thrown (the reply path must not break).
 * Non-malformed errors (network/DB) are routed to onError immediately.
 * Matching remains a best-effort side effect routed to onError on failure.
 *
 * CRM-02: when a lead newly becomes qualified, advance the pipeline stage to
 * `contacted` with a written justification (model reason or synthesized).
 */
export async function runLeadSideEffects(
  buyerJid: string,
  deps: LeadSideEffectDeps,
): Promise<void> {
  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  let outcome: LeadExtractOutcome | null = null;
  try {
    outcome = await deps.extract(buyerJid);
  } catch (err) {
    if (err instanceof MalformedLlmResponse) {
      deps.onExtractionBreadcrumb?.(buyerJid, err, 1);
      await sleep(retryDelayMs);
      try {
        outcome = await deps.extract(buyerJid);
      } catch (err2) {
        deps.onExtractionBreadcrumb?.(buyerJid, err2, 2);
        (deps.onError ?? (() => {}))(
          new Error(`lead_extraction_failed (${buyerJid}): ${(err2 as Error).message}`),
        );
        return;
      }
    } else {
      (deps.onError ?? (() => {}))(
        new Error(`lead_extraction_failed (${buyerJid}): ${(err as Error).message}`),
      );
      return;
    }
  }
  if (!outcome) return;

  if (outcome.extracted) {
    const move = autoStageForExtraction({
      previousState: outcome.previousState,
      nextState: outcome.nextState,
      qualificationReason: outcome.qualificationReason,
      locale: outcome.locale,
      signals: outcome.signals,
    });
    if (move) {
      try {
        await advanceLeadStage({
          leadId: outcome.lead.id,
          toStage: move.toStage,
          reason: move.reason,
          source: 'ai',
        });
      } catch (err) {
        (deps.onError ?? (() => {}))(err);
      }
    }
  }

  try {
    await deps.match(deps.userId, outcome.lead);
  } catch (err) {
    (deps.onError ?? (() => {}))(err);
  }
}
