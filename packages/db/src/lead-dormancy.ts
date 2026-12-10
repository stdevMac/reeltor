import { eq, sql } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { leads } from './schema';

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
): Promise<void> {
  const [row] = await db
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
  });
}
