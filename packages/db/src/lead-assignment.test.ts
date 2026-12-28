import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import {
  UNCLAIMED_ESCALATION_MINUTES,
  claimLead,
  claimUnclaimedEscalations,
  passOnLeadsOfPausedMembers,
  pickNextAssignee,
  setMemberAvailability,
} from './lead-assignment';
import { createOrganization } from './org';
import { reassignLead } from './reassign';
import { countMemberUsage, memberCapReached, returnMemberUsage } from './usage-counters';
import {
  conversations,
  leadEvents,
  leads,
  messages,
  notifications,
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
    await db.delete(conversations);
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
    await db.delete(conversations);
    await db.delete(orgMembers);
    await db.delete(organizations);
  });

  describe('an agent who paused', () => {
    async function buyerWrites(at = new Date(), direction: 'in' | 'out' = 'in') {
      const buyerJid = `54911${rnd()}@s.whatsapp.net`;
      const [thread] = await db
        .insert(conversations)
        .values({ userId: agentId, orgId, buyerJid })
        .returning();
      await db.insert(messages).values({
        conversationId: thread!.id,
        direction,
        bodyText: 'Hola',
        createdAt: at,
      });
      const [lead] = await db
        .insert(leads)
        .values({ userId: agentId, orgId, buyerJid, conversationId: thread!.id, preferences: {}, state: 'soft' })
        .returning();
      return { leadId: lead!.id, threadId: thread!.id };
    }
    const holder = async (id: string) =>
      (await db.select().from(leads).where(eq(leads.id, id)))[0]!.userId;
    const pause = () => setMemberAvailability({ orgId, userId: agentId, acceptingLeads: false });

    it('hands only new buyers to a teammate, and tells them', async () => {
      const before = await buyerWrites();
      await pause();
      const added = await buyerWrites(new Date(), 'out');
      const returning = await buyerWrites(new Date(Date.now() - 86_400_000));
      const relayed = await buyerWrites();
      await db.insert(messages).values({
        conversationId: relayed.threadId,
        direction: 'agent_reply_in',
        bodyText: 'Hola, soy Ana',
      });
      const approved = await buyerWrites();
      await db.insert(messages).values({
        conversationId: approved.threadId,
        direction: 'out',
        bodyText: 'Sí, tiene',
        aiMeta: { source: 'ai', approvedDraft: true, afterAlert: true },
      });
      const opened = await buyerWrites();
      await db.insert(messages).values({
        conversationId: opened.threadId,
        direction: 'out',
        bodyText: 'Hola, te muestro una propiedad',
        aiMeta: { source: 'ai_assist', firstTouch: true },
      });
      const byHand = await buyerWrites();
      await db.insert(leadEvents).values({ leadId: byHand.leadId, kind: 'assignment', actorUserId: ownerId });
      const taken = await buyerWrites();
      await db.update(conversations).set({ mode: 'taken_over' }).where(eq(conversations.id, taken.threadId));
      const fresh = await buyerWrites();

      expect(await passOnLeadsOfPausedMembers()).toBe(1);
      expect(await holder(fresh.leadId)).toBe(ownerId);
      const [thread] = await db.select().from(conversations).where(eq(conversations.id, fresh.threadId));
      expect(thread!.userId).toBe(ownerId);
      for (const kept of [before, added, returning, opened, relayed, approved, byHand, taken]) expect(await holder(kept.leadId)).toBe(agentId);
      const told = await db.select().from(notifications).where(eq(notifications.userId, ownerId));
      expect(told.map((n) => n.kind)).toEqual(['lead_assigned']);
      expect(await passOnLeadsOfPausedMembers()).toBe(0);
    });

    it('leaves buyers from before the last hour', async () => {
      await pause();
      const monthAgo = new Date(Date.now() - 30 * 86_400_000);
      await db.update(orgMembers).set({ updatedAt: monthAgo }).where(eq(orgMembers.userId, agentId));
      const old = await buyerWrites(new Date(Date.now() - 2 * 3_600_000));
      expect(await passOnLeadsOfPausedMembers()).toBe(0);
      expect(await holder(old.leadId)).toBe(agentId);
    });

    it('does not say a buyer went unclaimed once somebody answered, or to the owner about their own', async () => {
      const long = new Date(Date.now() - 3_600_000);
      const answered = await buyerWrites();
      const waiting = await buyerWrites();
      const owners = await buyerWrites();
      for (const { leadId: id } of [answered, waiting, owners]) {
        await db.update(leads).set({ assignedAt: long }).where(eq(leads.id, id));
      }
      await db.insert(messages).values({
        conversationId: answered.threadId,
        direction: 'agent_reply_in',
        bodyText: 'Hola',
      });
      await reassignLead({ orgId, leadId: owners.leadId, toUserId: ownerId });
      const told = (await claimUnclaimedEscalations(new Date())).map((c) => c.id);
      expect(told).toContain(waiting.leadId);
      expect(told).not.toContain(answered.leadId);
      expect(told).not.toContain(owners.leadId);
    });

    it('keeps new buyers once they are back', async () => {
      await pause();
      await setMemberAvailability({ orgId, userId: agentId, acceptingLeads: true });
      await buyerWrites();
      expect(await passOnLeadsOfPausedMembers()).toBe(0);
    });
  });

  it('counts a member without a cap, stops one at the cap, and gives one back', async () => {
    const usage = { userId: agentId, orgId, kind: 'message' as const };
    expect(await countMemberUsage(usage)).toEqual({ allowed: true, cap: null });
    expect(await memberCapReached(usage)).toBe(false);
    await db.update(orgMembers).set({ monthlyMessageCap: 1 }).where(eq(orgMembers.userId, agentId));
    expect(await memberCapReached(usage)).toBe(true);
    expect(await countMemberUsage(usage)).toEqual({ allowed: false, cap: 1 });
    await returnMemberUsage(usage);
    expect(await memberCapReached(usage)).toBe(false);
    expect(await countMemberUsage(usage)).toEqual({ allowed: true, cap: 1 });
    expect(await countMemberUsage({ ...usage, orgId: null })).toEqual({ allowed: true, cap: null });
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
