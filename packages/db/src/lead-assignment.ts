import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { messageKindIn } from './message-kind';
import { createNotification } from './notifications';
import { reassignLead } from './reassign';
import { leads, orgMembers, organizations } from './schema';
import { lockBuyers } from './workspace-scope';

/** Minutes after assignment before an unclaimed lead escalates to the owner. */
export const UNCLAIMED_ESCALATION_MINUTES = 10;

export interface AssigneeCandidate {
  userId: string;
  acceptingLeads: boolean;
  lastAssignedAt: Date | null;
}

/**
 * Pure rotation pick: prefer members who accept leads, never-assigned first,
 * then oldest last_assigned_at. Fall back to the org owner when nobody is free.
 */
export function pickNextAssignee(
  members: AssigneeCandidate[],
  ownerUserId: string,
): string {
  const available = members.filter((m) => m.acceptingLeads);
  if (available.length === 0) return ownerUserId;
  const sorted = [...available].sort((a, b) => {
    if (a.lastAssignedAt === null && b.lastAssignedAt === null) return 0;
    if (a.lastAssignedAt === null) return -1;
    if (b.lastAssignedAt === null) return 1;
    return a.lastAssignedAt.getTime() - b.lastAssignedAt.getTime();
  });
  return sorted[0]!.userId;
}

/**
 * Round-robin assign a lead to the next available teammate.
 *
 * reassignLead owns its own transaction (pair atomicity), so rotation is:
 * lock members + pick + bump last_assigned_at, then reassign, then stamp the
 * lead assignment timers and write the timeline event.
 */
export async function assignRoundRobin(input: {
  orgId: string;
  leadId: string;
}): Promise<{ toUserId: string }> {
  const now = new Date();
  const toUserId = await db.transaction(async (tx) => {
    const [org] = await tx
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, input.orgId));
    if (!org) throw new Error('org_not_found');
    // Writing a team buyer locks the agents' memberships too.
    await lockBuyers(tx, { orgId: input.orgId, userId: org.ownerUserId });

    const members = await tx
      .select({
        userId: orgMembers.userId,
        acceptingLeads: orgMembers.acceptingLeads,
        lastAssignedAt: orgMembers.lastAssignedAt,
        status: orgMembers.status,
        role: orgMembers.role,
      })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.status, 'active'),
        ),
      )
      .for('update');

    // Viewers are read-only and cannot own spend-producing work.
    const candidates: AssigneeCandidate[] = members
      .filter((m) => m.role !== 'viewer')
      .map((m) => ({
        userId: m.userId,
        acceptingLeads: m.acceptingLeads,
        lastAssignedAt: m.lastAssignedAt,
      }));

    const winner = pickNextAssignee(candidates, org.ownerUserId);
    await tx
      .update(orgMembers)
      .set({ lastAssignedAt: now })
      .where(
        and(
          eq(orgMembers.orgId, input.orgId),
          eq(orgMembers.userId, winner),
        ),
      );
    return winner;
  });

  await reassignLead({
    orgId: input.orgId,
    leadId: input.leadId,
    toUserId,
  });

  await db
    .update(leads)
    .set({
      assignedAt: now,
      claimedAt: null,
      assignmentEscalatedAt: null,
    })
    .where(and(eq(leads.id, input.leadId), eq(leads.orgId, input.orgId)));

  await recordLeadEvent({
    leadId: input.leadId,
    kind: 'assignment',
    source: 'system',
    data: { toUserId, mode: 'round_robin' },
  });
  await createNotification({
    userId: toUserId,
    orgId: input.orgId,
    kind: 'lead_assigned',
    data: { leadId: input.leadId },
    dedupeKey: `lead_assigned:${input.leadId}:${now.toISOString()}`,
  });

  return { toUserId };
}

/**
 * Mark a lead claimed by its current assignee. Single-winner: only the first
 * UPDATE that matches user_id + claimed_at IS NULL returns a row.
 */
export async function claimLead(input: {
  leadId: string;
  userId: string;
}): Promise<boolean> {
  const now = new Date();
  const [row] = await db
    .update(leads)
    .set({ claimedAt: now })
    .where(
      and(
        eq(leads.id, input.leadId),
        eq(leads.userId, input.userId),
        isNull(leads.claimedAt),
      ),
    )
    .returning({ id: leads.id });
  if (!row) return false;
  await recordLeadEvent({
    leadId: input.leadId,
    kind: 'assignment',
    actorUserId: input.userId,
    source: 'agent',
    data: { claimed: true },
  });
  return true;
}

/** The agent wrote in the thread, or approved what the assistant wrote. */
const agentAnswered = () =>
  sql`(${messageKindIn(['agent_inbox', 'agent_phone'], 'msg')} OR msg.ai_meta->'afterAlert' = 'true'::jsonb)`;

/**
 * Buyers who first wrote in the last hour, after their agent paused, go to a
 * teammate who accepts leads, or to the owner. Not the ones the agent answered
 * or has a visit with, not the ones somebody assigned by hand, and not contacts
 * the agent added. The hour keeps older threads where they are when the agent
 * paused before this ran, or when nobody was there to take them. Returns how
 * many moved.
 */
export async function passOnLeadsOfPausedMembers(): Promise<number> {
  const rows = await db.execute<{ id: string; org_id: string }>(sql`
    SELECT l.id, l.org_id
    FROM leads l
    JOIN org_members m ON m.org_id = l.org_id AND m.user_id = l.user_id
    JOIN organizations o ON o.id = l.org_id
    JOIN conversations c ON c.id = l.conversation_id AND c.org_id = l.org_id
    WHERE m.status = 'active'
      AND NOT m.accepting_leads
      AND l.assigned_at IS NULL
      AND l.merged_into_lead_id IS NULL
      AND l.created_at > m.updated_at
      AND c.mode NOT IN ('taken_over', 'opted_out')
      AND (
        SELECT min(msg.created_at) FROM messages msg
        WHERE msg.conversation_id = c.id AND msg.direction = 'in'
      ) > GREATEST(m.updated_at, now() - interval '1 hour')
      AND NOT EXISTS (
        SELECT 1 FROM messages msg
        WHERE msg.conversation_id = c.id
          -- They wrote first, or answered.
          AND (${agentAnswered()} OR ${messageKindIn(['first_touch'], 'msg')})
      )
      AND NOT EXISTS (
        SELECT 1 FROM lead_events e
        WHERE e.lead_id = l.id AND e.kind = 'assignment' AND e.actor_user_id IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM viewings v
        WHERE v.conversation_id = c.id AND v.status IN ('pending', 'confirmed')
      )
      AND (
        o.owner_user_id <> l.user_id
        OR EXISTS (
          SELECT 1 FROM org_members t
          WHERE t.org_id = l.org_id AND t.status = 'active'
            AND t.accepting_leads AND t.role <> 'viewer'
        )
      )
    ORDER BY l.created_at
    LIMIT 200
  `);
  let moved = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      await assignRoundRobin({ orgId: row.org_id, leadId: row.id });
      moved++;
    } catch (err) {
      // The next run tries again.
      console.error('[lead-assignment] could not pass on lead', row.id, err);
    }
  }
  return moved;
}

/** Flip an org member's lead availability flag. */
export async function setMemberAvailability(input: {
  orgId: string;
  userId: string;
  acceptingLeads: boolean;
}): Promise<void> {
  await db
    .update(orgMembers)
    .set({ acceptingLeads: input.acceptingLeads, updatedAt: new Date() })
    .where(
      and(
        eq(orgMembers.orgId, input.orgId),
        eq(orgMembers.userId, input.userId),
        eq(orgMembers.status, 'active'),
      ),
    );
}

/**
 * Claim leads that were assigned more than UNCLAIMED_ESCALATION_MINUTES ago
 * and nobody has opened or answered. The owner is not told about their own.
 * UPDATE ... RETURNING is the single-winner fence.
 */
export async function claimUnclaimedEscalations(
  now: Date,
): Promise<{ id: string; orgId: string; userId: string }[]> {
  const edge = new Date(
    now.getTime() - UNCLAIMED_ESCALATION_MINUTES * 60 * 1000,
  );
  const rows = await db.execute<{
    id: string;
    org_id: string;
    user_id: string;
  }>(sql`
    UPDATE leads
    SET assignment_escalated_at = ${now.toISOString()}::timestamptz
    WHERE claimed_at IS NULL
      AND assignment_escalated_at IS NULL
      AND assigned_at IS NOT NULL
      AND assigned_at < ${edge.toISOString()}::timestamptz
      AND org_id IS NOT NULL
      AND merged_into_lead_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM organizations o
        WHERE o.id = leads.org_id AND o.owner_user_id = leads.user_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM conversations c
        WHERE c.id = leads.conversation_id
          AND (
            c.mode = 'taken_over'
            OR EXISTS (
              SELECT 1 FROM messages msg
              WHERE msg.conversation_id = c.id
                AND msg.created_at > leads.assigned_at
                AND ${agentAnswered()}
            )
          )
      )
    RETURNING id, org_id, user_id
  `);
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    userId: r.user_id,
  }));
}
