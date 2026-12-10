import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import {
  UNCLAIMED_ESCALATION_MINUTES,
  claimLead,
  claimUnclaimedEscalations,
  pickNextAssignee,
  setMemberAvailability,
} from './lead-assignment';
import { createOrganization } from './org';
import {
  leadEvents,
  leads,
  orgMembers,
  organizations,
  users,
} from './schema';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('pickNextAssignee', () => {
  const members = [
    { userId: 'a', acceptingLeads: true, lastAssignedAt: new Date('2026-07-01') },
    { userId: 'b', acceptingLeads: true, lastAssignedAt: null },
    { userId: 'c', acceptingLeads: false, lastAssignedAt: null },
  ];

  it('prefers a member who has never been assigned', () => {
    expect(pickNextAssignee(members, 'owner')).toBe('b');
  });

  it('skips members who turned availability off', () => {
    expect(
      pickNextAssignee(
        members.filter((m) => m.userId !== 'b'),
        'owner',
      ),
    ).toBe('a');
  });

  it('falls back to the owner when nobody is available', () => {
    expect(
      pickNextAssignee(
        [{ userId: 'c', acceptingLeads: false, lastAssignedAt: null }],
        'owner',
      ),
    ).toBe('owner');
  });

  it('rotates by oldest assignment', () => {
    expect(
      pickNextAssignee(
        [
          { userId: 'a', acceptingLeads: true, lastAssignedAt: new Date('2026-07-02') },
          { userId: 'b', acceptingLeads: true, lastAssignedAt: new Date('2026-07-01') },
        ],
        'owner',
      ),
    ).toBe('b');
  });
});

describe('claimLead + escalations', () => {
  let ownerId: string;
  let agentId: string;
  let orgId: string;
  let leadId: string;

  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);

    const [owner] = await db
      .insert(users)
      .values({ email: `owner-${rnd()}@test.local` })
      .returning();
    ownerId = owner!.id;
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: `Agency ${rnd()}`,
    });
    orgId = org.id;

    const [agent] = await db
      .insert(users)
      .values({ email: `agent-${rnd()}@test.local` })
      .returning();
    agentId = agent!.id;
    await db.insert(orgMembers).values({
      orgId,
      userId: agentId,
      role: 'agent',
      status: 'active',
    });

    const [lead] = await db
      .insert(leads)
      .values({
        userId: agentId,
        orgId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: {},
        state: 'soft',
        assignedAt: new Date(Date.now() - (UNCLAIMED_ESCALATION_MINUTES + 1) * 60 * 1000),
        claimedAt: null,
      })
      .returning();
    leadId = lead!.id;
  });

  afterEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(orgMembers);
    await db.delete(organizations);
  });

  it('claimLead is single-winner under two concurrent claims', async () => {
    const [a, b] = await Promise.all([
      claimLead({ leadId, userId: agentId }),
      claimLead({ leadId, userId: agentId }),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const [row] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(row!.claimedAt).not.toBeNull();
  });

  it('claimUnclaimedEscalations returns only stale unclaimed leads', async () => {
    const now = new Date();
    const claimed = await claimUnclaimedEscalations(now);
    expect(claimed.map((c) => c.id)).toContain(leadId);

    // Second claim is a no-op (already escalated).
    expect(await claimUnclaimedEscalations(now)).toHaveLength(0);
  });

  it('setMemberAvailability flips accepting_leads', async () => {
    await setMemberAvailability({
      orgId,
      userId: agentId,
      acceptingLeads: false,
    });
    const [row] = await db
      .select()
      .from(orgMembers)
      .where(eq(orgMembers.userId, agentId));
    expect(row!.acceptingLeads).toBe(false);
  });
});
