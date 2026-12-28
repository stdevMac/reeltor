import { eq, sql } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { followMergedLead } from './lead-merge';
import { leads, type Lead } from './schema';

/** Qualified leads sleep after this many days of silence. */
export const DORMANT_QUALIFIED_DAYS = 30;
/** Qualified leads get a warning this many days before sleeping. */
export const DORMANT_QUALIFIED_WARN_DAYS = 25;
/** Never-qualified enquiries sleep after this many hours of silence. */
export const DORMANT_UNQUALIFIED_HOURS = 72;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Claim qualified leads that have gone quiet for the warn window and have not
 * been warned yet. UPDATE ... RETURNING so two workers cannot double-notify.
 */
export async function claimDormantWarnings(
  now: Date,
): Promise<{ id: string; userId: string }[]> {
  const edge = new Date(now.getTime() - DORMANT_QUALIFIED_WARN_DAYS * DAY_MS);
  const rows = await db.execute<{ id: string; user_id: string }>(sql`
    UPDATE leads
    SET dormant_warned_at = ${now.toISOString()}::timestamptz
    WHERE state = 'qualified'
      AND merged_into_lead_id IS NULL
      AND dormant_at IS NULL
      AND dormant_warned_at IS NULL
      AND coalesce(last_message_at, last_updated_at) < ${edge.toISOString()}::timestamptz
    RETURNING id, user_id
  `);
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id,
    userId: r.user_id,
  }));
}

/**
 * Claim leads that have exceeded their dormancy timer (asymmetric by state).
 * Sets dormant_at and writes one `dormant` timeline event per claimed row.
 */
export async function claimDormantLeads(
  now: Date,
): Promise<{ id: string; userId: string }[]> {
  const qualifiedEdge = new Date(
    now.getTime() - DORMANT_QUALIFIED_DAYS * DAY_MS,
  );
  const softEdge = new Date(
    now.getTime() - DORMANT_UNQUALIFIED_HOURS * HOUR_MS,
  );
  const rows = await db.execute<{ id: string; user_id: string }>(sql`
    UPDATE leads
    SET dormant_at = ${now.toISOString()}::timestamptz
    WHERE dormant_at IS NULL
      AND merged_into_lead_id IS NULL
      AND (
        (state = 'qualified' AND coalesce(last_message_at, last_updated_at) < ${qualifiedEdge.toISOString()}::timestamptz)
        OR
        (state = 'soft' AND coalesce(last_message_at, last_updated_at) < ${softEdge.toISOString()}::timestamptz)
      )
    RETURNING id, user_id
  `);
  const claimed = (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id,
    userId: r.user_id,
  }));
  for (const row of claimed) {
    await recordLeadEvent({
      leadId: row.id,
      kind: 'dormant',
      source: 'system',
      body: 'Lead marked sleeping after a period of silence.',
      data: { claimedAt: now.toISOString() },
    });
  }
  return claimed;
}

/**
 * Clear both dormancy timers and write a `woken` event. Called when activity
 * resumes (new buyer message, agent note, stage move, etc.).
 */
export async function wakeLead(
  leadId: string,
  reason: string,
  executor: Pick<typeof db, 'insert' | 'update'> = db,
): Promise<void> {
  const [row] = await executor
    .update(leads)
    .set({ dormantAt: null, dormantWarnedAt: null })
    .where(eq(leads.id, leadId))
    .returning({ id: leads.id });
  if (!row) return;
  await recordLeadEvent({
    leadId,
    kind: 'woken',
    source: 'system',
    body: reason,
    data: { reason },
    executor,
  });
}

/**
 * A buyer wrote or booked: stamp the activity on the lead that stands for
 * `row` now, and wake it if it was sleeping, as an inbound message does.
 */
export async function touchLead(
  tx: Pick<typeof db, 'select' | 'insert' | 'update'>,
  row: Lead,
  activity: {
    /** Whose thread this is. A teammate's lead keeps the thread it has. */
    userId: string;
    /** Null when the activity must not link a thread. */
    conversationId: string | null;
    /** Link this thread even when the lead already has one. */
    replaceThread: boolean;
    now: Date;
  },
): Promise<void> {
  const lead = await followMergedLead(tx, row);
  const link =
    activity.conversationId !== null &&
    lead.userId === activity.userId &&
    (activity.replaceThread || lead.conversationId === null);
  await tx
    .update(leads)
    .set({
      ...(link ? { conversationId: activity.conversationId } : {}),
      lastUpdatedAt: activity.now,
      lastMessageAt: activity.now,
    })
    .where(eq(leads.id, lead.id));
  if (lead.dormantAt || lead.dormantWarnedAt) {
    await wakeLead(lead.id, 'reply', tx);
  }
}
