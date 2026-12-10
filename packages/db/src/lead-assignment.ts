import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { recordLeadEvent } from './lead-events';
import { reassignLead } from './reassign';
import { leads, orgMembers, organizations } from './schema';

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
 * and nobody has opened. UPDATE ... RETURNING is the single-winner fence.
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
    RETURNING id, org_id, user_id
  `);
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: r.id,
    orgId: r.org_id,
    userId: r.user_id,
  }));
}
