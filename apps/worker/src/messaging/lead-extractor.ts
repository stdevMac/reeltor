import { and, desc, eq, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  actorRecordPredicate,
  conversations,
  db,
  followMergedLead,
  leads,
  lockBuyers,
  lockWorkspaceTransition,
  messages,
  resolveWorkspaceScope,
  wakeLead,
  type Lead,
  type LeadPreferences,
  type WorkspaceScope,
} from '@reeltor/db';
import {
  extractLeadPreferences,
  mergePreferences,
  type ChatLocale,
  type HistoryEntry,
  type LlmClient,
} from '@reeltor/conversation';
import { messageSpeaker } from '@reeltor/db/message-kind';
import { buyerTurnText } from './buyer-turn-text';
import type { ExtractionLocale } from './lead-auto-stage';

const HISTORY_LIMIT = 60;

function toChatLocale(s: string | null | undefined): ChatLocale {
  const v = (s ?? '').toLowerCase();
  if (v.startsWith('pt')) return 'pt';
  if (v.startsWith('es')) return 'es';
  return 'en';
}

function toExtractionLocale(s: string | null | undefined): ExtractionLocale {
  return toChatLocale(s);
}

function signalsFromPreferences(p: LeadPreferences): {
  budget: boolean;
  beds: boolean;
  neighborhood: boolean;
  timeline: boolean;
} {
  return {
    budget:
      p.budgetMinUsd != null ||
      p.budgetMaxUsd != null ||
      p.budgetNativeMin != null ||
      p.budgetNativeMax != null,
    beds: p.beds != null,
    neighborhood: (p.neighborhoods?.length ?? 0) > 0,
    timeline: p.timeline != null,
  };
}

// LE-4: extraction runs on the 1st buyer message and every Nth thereafter
// (messages 1, 4, 7, ...) to bound LLM cost on long conversations. The
// counter is per-instance + per-buyerJid; on process restart it resets so
// the next message always extracts (safe after a reconnect).
export const EXTRACT_EVERY_N = 3;

export interface LeadExtractorOptions {
  userId: string;
  /** Null when no model is configured: the buyer is still saved as a soft lead. */
  llm: LlmClient | null;
  /** Override the cadence gate (default EXTRACT_EVERY_N=3; tests pass 1). */
  extractEveryN?: number;
}

/** Outcome of a lead extraction attempt, including stage-move inputs. */
export interface LeadExtractOutcome {
  lead: Lead;
  previousState: 'soft' | 'qualified';
  nextState: 'soft' | 'qualified';
  qualificationReason: string | null;
  locale: ExtractionLocale;
  signals: {
    budget: boolean;
    beds: boolean;
    neighborhood: boolean;
    timeline: boolean;
  };
  /** True when the LLM ran this turn (auto-stage may apply). */
  extracted: boolean;
}

export class LeadExtractor {
  private readonly counts = new Map<string, number>();

  constructor(private readonly opts: LeadExtractorOptions) {}

  async extract(buyerJid: string): Promise<LeadExtractOutcome | null> {
    const prev = this.counts.get(buyerJid) ?? 0;
    const seen = prev + 1;
    this.counts.set(buyerJid, seen);
    try {
      return await this.extractAt(buyerJid, seen);
    } catch (err) {
      // LE-4 / LE-6: a failed attempt must NOT consume a cadence slot. If we
      // advanced the counter on a throw, the LE-6 retry (which calls extract()
      // again) would land on a gated message number, skip the LLM, and return
      // the (still-unwritten) DB row — silently swallowing the failure for any
      // everyN > 1. Roll back so the retry re-evaluates as the same message.
      this.counts.set(buyerJid, prev);
      throw err;
    }
  }

  private async extractAt(
    buyerJid: string,
    seen: number,
  ): Promise<LeadExtractOutcome | null> {
    let scope: WorkspaceScope;
    try {
      scope = await resolveWorkspaceScope(this.opts.userId);
    } catch (error) {
      // A stale runner job may outlive account deletion. With no actor row
      // there cannot be an authorized conversation or lead to extract.
      if (
        error instanceof Error &&
        error.message.startsWith('workspace actor not found:')
      ) {
        return null;
      }
      throw error;
    }
    const everyN = this.opts.extractEveryN ?? EXTRACT_EVERY_N;
    // Extract on message 1, then every Nth (4, 7, ...). On a skipped call,
    // return the existing lead row without spending an LLM call.
    const shouldExtract = seen === 1 || (seen - 1) % everyN === 0;
    if (!shouldExtract) {
      const [byAddress] = await db
        .select()
        .from(leads)
        .where(
          and(actorRecordPredicate(scope, leads), eq(leads.buyerJid, buyerJid)),
        )
        .limit(1);
      if (!byAddress) return null;
      const existing = await followMergedLead(db, byAddress);
      return {
        lead: existing,
        previousState: existing.state,
        nextState: existing.state,
        qualificationReason: null,
        locale: 'en',
        signals: signalsFromPreferences(existing.preferences),
        extracted: false,
      };
    }

    const [conv] = await db
      .select()
      .from(conversations)
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    if (!conv) return null;

    const rows = await db
      .select({
        direction: messages.direction,
        waMessageId: messages.waMessageId,
        bodyText: messages.bodyText,
        aiMeta: messages.aiMeta,
      })
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      // Newest first, then flipped: a long thread must not freeze extraction on
      // its first HISTORY_LIMIT messages.
      .orderBy(desc(messages.createdAt))
      .limit(HISTORY_LIMIT);
    rows.reverse();

    const history: HistoryEntry[] = [];
    for (const r of rows) {
      const who = messageSpeaker(r);
      const text = who === 'buyer' ? buyerTurnText(r) : r.bodyText;
      if (who && text) history.push({ who, text });
    }
    if (history.length === 0) return null;

    const result = this.opts.llm
      ? await extractLeadPreferences({
          history,
          buyerLocale: toChatLocale(conv.buyerLocale),
          llm: this.opts.llm,
        })
      : {
          preferences: {} satisfies LeadPreferences,
          state: 'soft' as const,
          qualificationReason: null,
        };

    const upserted = await upsertLeadRow({
      userId: this.opts.userId,
      conversationId: conv.id,
      buyerJid,
      preferences: result.preferences,
      state: result.state,
    });

    return {
      lead: upserted.lead,
      previousState: upserted.previousState,
      nextState: upserted.lead.state,
      qualificationReason: result.qualificationReason,
      locale: toExtractionLocale(conv.buyerLocale),
      signals: signalsFromPreferences(result.preferences),
      extracted: this.opts.llm !== null,
    };
  }
}

/** A qualified lead stays so, and one the agent set back stays back. */
const stateAfter = (lead: Lead, read: 'soft' | 'qualified'): 'soft' | 'qualified' =>
  lead.state === 'qualified' || lead.preferences.agentSetFields?.includes('state')
    ? lead.state
    : read;

async function upsertLeadRow(input: {
  userId: string;
  conversationId: string;
  buyerJid: string;
  preferences: LeadPreferences;
  state: 'soft' | 'qualified';
}): Promise<{ lead: Lead; previousState: 'soft' | 'qualified' }> {
  const result = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);

    // The LLM runs outside this transaction. Re-read the authoritative parent
    // only after the transition lock so a Team created during extraction cannot
    // leave the late lead stamped with the transcript's stale Personal scope.
    const [conversation] = await tx
      .select({ userId: conversations.userId, orgId: conversations.orgId })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .limit(1);
    if (!conversation || conversation.userId !== input.userId) {
      throw new Error('conversation not owned by lead agent');
    }
    const orgId = conversation.orgId;
    await lockBuyers(tx, { orgId, userId: input.userId });
    const now = new Date();
    const identity =
      orgId === null
        ? and(eq(leads.userId, input.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, input.userId), eq(leads.orgId, orgId));
    // LE-2: read the existing lead and deep-merge so a noisier follow-up
    // transcript never erases a known fact or downgrades a qualified lead.
    const [byAddress] = await tx
      .select()
      .from(leads)
      .where(and(identity, eq(leads.buyerJid, input.buyerJid)))
      .limit(1);
    const existing = byAddress && (await followMergedLead(tx, byAddress));
    if (!existing && orgId !== null) {
      const [sameTeamLead] = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(and(eq(leads.orgId, orgId), eq(leads.buyerJid, input.buyerJid)))
        .limit(1);
      if (sameTeamLead) {
        throw new AssignedRecordCollisionError('lead', input.buyerJid);
      }
    }
    const previousState: 'soft' | 'qualified' = existing?.state ?? 'soft';
    const wasDormant =
      existing != null &&
      (existing.dormantAt != null || existing.dormantWarnedAt != null);
    const mergedPrefs = existing
      ? mergePreferences(existing.preferences, input.preferences)
      : input.preferences;
    const mergedState: 'soft' | 'qualified' =
      existing ? stateAfter(existing, input.state) : input.state;
    // WS-6 / LE-1: stamp lastMessageAt on every extraction (drives the
    // HOT/WARM/COLD pill and the dashboard HOT count).
    const values = {
      userId: input.userId,
      orgId,
      conversationId: input.conversationId,
      buyerJid: input.buyerJid,
      preferences: mergedPrefs,
      state: mergedState,
      lastUpdatedAt: now,
      lastMessageAt: now,
    };
    if (existing) {
      const [updated] = await tx
        .update(leads)
        .set({
          preferences: mergedPrefs,
          state: mergedState,
          // A lead and its thread share one agent, so a lead that now belongs
          // to a teammate keeps the thread it has.
          ...(existing.userId === input.userId
            ? { conversationId: input.conversationId }
            : {}),
          lastUpdatedAt: now,
          lastMessageAt: now,
        })
        .where(eq(leads.id, existing.id))
        .returning();
      if (!updated) throw new Error('lead update returned no row');
      return {
        lead: updated,
        previousState,
        wakeLeadId: wasDormant ? existing.id : null,
      };
    }

    const [created] = await tx
      .insert(leads)
      .values(values)
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { lead: created, previousState: 'soft' as const, wakeLeadId: null };
    }

    const [raceRow] = await tx
      .select()
      .from(leads)
      .where(and(identity, eq(leads.buyerJid, input.buyerJid)))
      .limit(1);
    if (!raceRow) {
      throw new AssignedRecordCollisionError('lead', input.buyerJid);
    }
    const raceWinner = await followMergedLead(tx, raceRow);
    const racePrevious = raceWinner.state;
    const raceWasDormant =
      raceWinner.dormantAt != null || raceWinner.dormantWarnedAt != null;
    const [updated] = await tx
      .update(leads)
      .set({
        preferences: mergePreferences(
          raceWinner.preferences,
          input.preferences,
        ),
        state: stateAfter(raceWinner, input.state),
        ...(raceWinner.userId === input.userId
          ? { conversationId: input.conversationId }
          : {}),
        lastUpdatedAt: now,
        lastMessageAt: now,
      })
      .where(eq(leads.id, raceWinner.id))
      .returning();
    if (!updated) throw new Error('lead upsert returned no row');
    return {
      lead: updated,
      previousState: racePrevious,
      wakeLeadId: raceWasDormant ? raceWinner.id : null,
    };
  });

  // lastMessageAt advanced: clear dormancy after the upsert commits so the
  // wake event lands on the same lead the agent just reopened.
  if (result.wakeLeadId) {
    try {
      await wakeLead(result.wakeLeadId, 'reply');
    } catch {
      // Best-effort; the next sweep or activity will re-attempt.
    }
  }
  return { lead: result.lead, previousState: result.previousState };
}
