import { and, eq, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  aggregateRecordPredicate,
  db,
  leadEvents,
  leads,
  listLeadEvents,
  recordLeadEvent,
  resolveWorkspaceScope,
  type LeadEventRow,
} from '@reeltor/db';

export const LEAD_NOTE_MAX = 4000;

/** Newest-first timeline for a lead the caller can see. */
export async function loadLeadTimeline(
  userId: string,
  leadId: string,
  limit = 50,
): Promise<LeadEventRow[]> {
  const scope = await resolveWorkspaceScope(userId);
  const [owned] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, leadId), aggregateRecordPredicate(scope, leads)));
  if (!owned) throw new Error('lead_not_found');
  return listLeadEvents(leadId, limit);
}

/**
 * Append a dated, authored note.
 *
 * The legacy single `preferences.agentNotes` blob is ADOPTED into the timeline
 * the first time a note is written (once, guarded by a marker in the event
 * data) and is deliberately left in place on the lead: nothing an agency wrote
 * is destroyed by this migration path, and the old field keeps rendering until
 * it is empty.
 */
export async function addLeadNote(
  userId: string,
  leadId: string,
  body: string,
): Promise<void> {
  const text = body.trim().slice(0, LEAD_NOTE_MAX);
  const scope = await resolveWorkspaceScope(userId);
  const [lead] = await db
    .select({ id: leads.id, preferences: leads.preferences })
    .from(leads)
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)));
  if (!lead) throw new Error('lead_not_found');
  if (text.length === 0) return;

  const legacy = lead.preferences?.agentNotes?.trim();
  if (legacy) {
    const existing = await db
      .select({ id: leadEvents.id })
      .from(leadEvents)
      .where(
        and(
          eq(leadEvents.leadId, leadId),
          eq(leadEvents.kind, 'note'),
          sql`${leadEvents.data} @> ${JSON.stringify({ adoptedLegacyNote: true })}::jsonb`,
        ),
      );
    if (existing.length === 0) {
      await recordLeadEvent({
        leadId,
        kind: 'note',
        actorUserId: userId,
        source: 'agent',
        body: legacy,
        data: { adoptedLegacyNote: true },
      });
    }
  }

  await recordLeadEvent({
    leadId,
    kind: 'note',
    actorUserId: userId,
    source: 'agent',
    body: text,
  });
}
