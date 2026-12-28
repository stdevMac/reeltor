import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leadEvents,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  orgMembers,
  users,
  viewings,
} from '@reeltor/db';
import {
  createListing,
  ensureWebChatConversation,
  e164ToJid,
  promoteWebChatConversation,
} from '../src';
import {
  __setPromotionBeforeLeadInsertForTests,
  __setPromotionBeforeUserLockForTests,
} from '../src/web-chat-promotion';

const SESSION = '11111111-2222-3333-4444-555555555555';
const PHONE = '+5491155551234';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(
  slug = `agent-${rnd()}`,
): Promise<{ userId: string; slug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug,
    displayName: 'Marketing Demo',
    bio: 'Helping buyers in Recoleta since 2018.',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR', 'en'],
  });
  return { userId: u.id, slug };
}

describe('promoteWebChatConversation', () => {
  let userId: string;
  let listingId: string;

  beforeEach(async () => {
    __setPromotionBeforeLeadInsertForTests(null);
    __setPromotionBeforeUserLockForTests(null);
    await db.delete(matchScores);
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);

    const agent = await seedAgent();
    userId = agent.userId;
    const listing = await createListing(userId, {
      title: 'Recoleta 3 amb',
      status: 'active',
      addressFull: '1',
    });
    listingId = listing.id;
  });

  it('cannot leave a late Personal lead when Team creation races promotion', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setPromotionBeforeLeadInsertForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const promotionPromise = promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    await reachedBarrier;
    const organizationPromise = createOrganization({
      ownerUserId: userId,
      name: `Promotion transition ${rnd()}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    const [promotion, created] = await Promise.all([
      promotionPromise,
      organizationPromise,
    ]);
    const [lead] = await db
      .select({ orgId: leads.orgId })
      .from(leads)
      .where(eq(leads.conversationId, promotion.conversation.id));
    expect(lead?.orgId).toBe(created.org.id);
  });

  it('promotion sets name, flips pendingContact, creates the lead with source web_chat', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    const res = await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    expect(res.promoted).toBe(true);

    const [updated] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(updated!.pendingContact).toBe(false);
    expect(updated!.buyerName).toBe('Ana');
    // The conversation KEEPS its web: jid for session continuity — the widget's
    // per-turn ensureWebChatConversation lookup must keep resolving this thread.
    expect(updated!.buyerJid).toBe(`web:${SESSION}`);

    // The lead carries the phone identity (JID + preferences.phone) for
    // WhatsApp deep-linking.
    const [lead] = await db
      .select()
      .from(leads)
      .where(eq(leads.conversationId, conv.id));
    expect(lead!.preferences).toMatchObject({
      source: 'web_chat',
      phone: PHONE,
    });
    expect(lead!.buyerJid).toBe(e164ToJid(PHONE));
    expect(lead!.state).toBe('soft');
  });

  it('stamps the captured WhatsApp onto open viewing holds for this thread', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    const startAt = new Date(Date.now() + 3 * 24 * 3600_000);
    const endAt = new Date(startAt.getTime() + 30 * 60_000);
    const [hold] = await db
      .insert(viewings)
      .values({
        userId,
        listingId,
        conversationId: conv.id,
        buyerJid: `web:${SESSION}`,
        buyerName: null,
        buyerWhatsappE164: null,
        startAt,
        endAt,
        status: 'pending',
        source: 'public_page',
        holdExpiresAt: new Date(Date.now() + 6 * 3600_000),
      })
      .returning();
    expect(hold).toBeTruthy();

    await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });

    const [updated] = await db
      .select()
      .from(viewings)
      .where(eq(viewings.id, hold!.id));
    expect(updated!.buyerJid).toBe(`web:${SESSION}`);
    expect(updated!.buyerWhatsappE164).toBe(PHONE);
    expect(updated!.buyerName).toBe('Ana');
  });

  it('serializes account deletion with promotion across rolling schema states', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setPromotionBeforeUserLockForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const promotion = promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    }).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason }),
    );
    await reachedBarrier;
    let deletionBlocked = false;
    try {
      await db.delete(users).where(eq(users.id, userId));
    } catch (error) {
      expect(error).toMatchObject({ cause: { code: '55P03' } });
      deletionBlocked = true;
    } finally {
      release();
    }

    const outcome = await promotion;
    if (deletionBlocked) {
      expect(outcome).toMatchObject({
        status: 'fulfilled',
        value: { promoted: true },
      });
    } else {
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({ message: 'conversation not found' }),
      });
    }
  });

  it('promotion is idempotent', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    const first = await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    expect(first.promoted).toBe(true);

    // Second call — already promoted.
    const second = await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Someone Else',
      phoneE164: '+5491166667777',
    });
    expect(second.promoted).toBe(false);

    const [updated] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    // Name unchanged from the first promotion; the web jid is kept throughout.
    expect(updated!.buyerName).toBe('Ana');
    expect(updated!.buyerJid).toBe(`web:${SESSION}`);
  });

  it('keeps the conversation resolvable by sessionId after promotion (no duplicate thread)', async () => {
    // Integration reality: the listing-chat route calls
    // ensureWebChatConversation({sessionId}) on EVERY turn. If promotion
    // renamed the conversation's jid, the next call would miss the
    // web:<sessionId> lookup and mint a fresh hidden duplicate. Assert the
    // post-promotion lookup returns the SAME (now visible) conversation.
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });

    const again = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    expect(again.id).toBe(conv.id);
    // The continued lookup must NOT re-hide the now-visible thread.
    expect(again.pendingContact).toBe(false);
    expect(again.buyerName).toBe('Ana');

    // Exactly one conversation exists for this session — no duplicate minted.
    const rows = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.userId, userId),
          eq(conversations.buyerJid, `web:${SESSION}`),
        ),
      );
    expect(rows).toHaveLength(1);
  });

  it('leaves the WhatsApp lead that already has the number its thread and preferences', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });

    // Production case: a real WhatsApp thread for the same agent already owns
    // the phone's JID AND has its lead row on (userId, phoneJid). Whoever typed
    // that number in the chat may not be its owner, so the lead keeps its WA
    // thread and its preferences, and only shows the new activity.
    const [existingWa] = await db
      .insert(conversations)
      .values({
        userId,
        listingId,
        buyerJid: e164ToJid(PHONE),
        buyerName: 'Pre-existing WA',
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .returning();
    expect(existingWa).toBeTruthy();
    await db.insert(leads).values({
      userId,
      conversationId: existingWa!.id,
      buyerJid: e164ToJid(PHONE),
      preferences: { beds: 3, budgetMaxUsd: 250000 },
      state: 'soft',
      lastUpdatedAt: new Date(0),
      lastMessageAt: new Date(0),
    });

    const res = await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    expect(res.promoted).toBe(true);

    const [updated] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    // The web conversation keeps its web: jid so the widget session continues
    // and the existing WA thread is left untouched.
    expect(updated!.buyerJid).toBe(`web:${SESSION}`);
    expect(updated!.pendingContact).toBe(false);
    expect(updated!.buyerName).toBe('Ana');

    // The existing WA conversation is untouched.
    const [waAfter] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, existingWa!.id));
    expect(waAfter!.buyerJid).toBe(e164ToJid(PHONE));
    expect(waAfter!.buyerName).toBe('Pre-existing WA');

    const [lead] = await db
      .select()
      .from(leads)
      .where(
        and(eq(leads.userId, userId), eq(leads.buyerJid, e164ToJid(PHONE))),
      );
    expect(lead!.conversationId).toBe(existingWa!.id);
    expect(lead!.preferences).toEqual({ beds: 3, budgetMaxUsd: 250000 });
    expect(lead!.lastMessageAt!.getTime()).toBeGreaterThan(0);
  });

  it('two concurrent promotions on the same conversation: exactly ONE wins (promoted:true)', async () => {
    // WC-d (L19): the old check-then-write (SELECT pendingContact → early
    // return → unconditional UPDATE) let two concurrent promotions for the same
    // conversation BOTH read pendingContact=true, BOTH run the update, and BOTH
    // return {promoted:true}. The caller fires notifyLeadArrived +
    // maybeCelebrateFirstLead per promoted:true → duplicate agent notification.
    // The flip must be atomic so only the winner reports promoted:true.
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });

    const [a, b] = await Promise.all([
      promoteWebChatConversation({
        conversationId: conv.id,
        name: 'Ana',
        phoneE164: PHONE,
      }),
      promoteWebChatConversation({
        conversationId: conv.id,
        name: 'Ana',
        phoneE164: PHONE,
      }),
    ]);

    // Exactly one promotion may claim the flip; the loser must report
    // promoted:false so the route does not double-notify.
    expect([a.promoted, b.promoted].filter(Boolean)).toHaveLength(1);

    // Net state is correct regardless of who won.
    const [updated] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(updated!.pendingContact).toBe(false);
    expect(updated!.buyerName).toBe('Ana');

    // No duplicate lead (the unique (userId, buyerJid) upsert already guards
    // this, but assert it to lock in the single-lead invariant).
    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.userId, userId));
    expect(leadRows).toHaveLength(1);
  });

  it('throws on malformed phone', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    await expect(
      promoteWebChatConversation({
        conversationId: conv.id,
        name: 'Bad',
        phoneE164: 'not-a-phone',
      }),
    ).rejects.toThrow('invalid phone');
  });

  it('shows the thread to the listing agent without taking the lead a teammate owns', async () => {
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Lead Assignment Team',
    });
    const second = await seedAgent();
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: second.userId,
      role: 'agent',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, second.userId));
    const [teamListing] = await db
      .insert(listings)
      .values({
        userId: second.userId,
        orgId: org.id,
        slug: `promotion-${rnd()}`,
        addressFull: 'Promotion collision listing',
      })
      .returning();
    const conv = await ensureWebChatConversation({
      agentUserId: second.userId,
      listingId: teamListing!.id,
      sessionId: SESSION,
    });
    const [firstLead] = await db
      .insert(leads)
      .values({
        userId,
        orgId: org.id,
        buyerJid: e164ToJid(PHONE),
        preferences: { beds: 3 },
        state: 'qualified',
        lastUpdatedAt: new Date(),
      })
      .returning();

    const res = await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    expect(res.promoted).toBe(true);
    expect(await db.select().from(leads)).toHaveLength(1);

    const [leadAfter] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, firstLead!.id));
    expect(leadAfter).toMatchObject({
      userId,
      conversationId: null,
      state: 'qualified',
    });
    const [convAfter] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(convAfter).toMatchObject({ pendingContact: false, buyerName: 'Ana' });
  });

  it('wakes a teammate’s lead that ours was merged into, on its own thread', async () => {
    const { org } = await createOrganization({ ownerUserId: userId, name: 'Merged Team' });
    const second = await seedAgent();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: second.userId, role: 'agent' });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, second.userId));
    const [teamListing] = await db
      .insert(listings)
      .values({
        userId: second.userId,
        orgId: org.id,
        slug: `promotion-${rnd()}`,
        addressFull: 'Merged lead listing',
      })
      .returning();
    const [kept] = await db
      .insert(leads)
      .values({ userId, orgId: org.id, buyerJid: 'web:kept', dormantAt: new Date() })
      .returning();
    await db.insert(leads).values({
      userId: second.userId,
      orgId: org.id,
      buyerJid: e164ToJid(PHONE),
      mergedIntoLeadId: kept!.id,
    });
    const conv = await ensureWebChatConversation({
      agentUserId: second.userId,
      listingId: teamListing!.id,
      sessionId: SESSION,
    });
    await promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    const [now] = await db.select().from(leads).where(eq(leads.id, kept!.id));
    expect(now).toMatchObject({ userId, conversationId: null, dormantAt: null });
    expect(now!.lastMessageAt).not.toBeNull();
  });

  it('still promotes the thread when a teammate wins the lead race', async () => {
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Promotion Race Team',
    });
    const second = await seedAgent();
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: second.userId,
      role: 'agent',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, second.userId));
    const [teamListing] = await db
      .insert(listings)
      .values({
        userId: second.userId,
        orgId: org.id,
        slug: `promotion-race-${rnd()}`,
        addressFull: 'Promotion race listing',
      })
      .returning();
    const conv = await ensureWebChatConversation({
      agentUserId: second.userId,
      listingId: teamListing!.id,
      sessionId: SESSION,
    });

    let release!: () => void;
    let reached!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setPromotionBeforeLeadInsertForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const promotion = promoteWebChatConversation({
      conversationId: conv.id,
      name: 'Ana',
      phoneE164: PHONE,
    });
    await reachedBarrier;
    await db.insert(leads).values({
      userId,
      orgId: org.id,
      buyerJid: e164ToJid(PHONE),
      preferences: { beds: 4 },
      state: 'qualified',
      lastUpdatedAt: new Date(),
    });
    release();

    expect((await promotion).promoted).toBe(true);
    const leadRows = await db.select().from(leads);
    expect(leadRows).toHaveLength(1);
    expect(leadRows[0]).toMatchObject({ userId, conversationId: null });
    const [after] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(after).toMatchObject({ pendingContact: false, buyerName: 'Ana' });
    __setPromotionBeforeLeadInsertForTests(null);
  });

  describe('replacePhone', () => {
    const WRONG = '+5491144440000';

    async function promotedWithWrongNumber() {
      const conv = await ensureWebChatConversation({
        agentUserId: userId,
        listingId,
        sessionId: SESSION,
      });
      await promoteWebChatConversation({
        conversationId: conv.id,
        name: 'Buyer',
        phoneE164: WRONG,
      });
      return conv;
    }
    const correct = (conversationId: string) =>
      promoteWebChatConversation({
        conversationId,
        name: 'Ana',
        phoneE164: PHONE,
        replacePhone: true,
      });

    it('moves the lead to the number the buyer submitted', async () => {
      const conv = await promotedWithWrongNumber();
      const res = await correct(conv.id);
      expect(res.promoted).toBe(false);
      expect(res.conversation.buyerName).toBe('Ana');
      const rows = await db.select().from(leads);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        conversationId: conv.id,
        buyerJid: e164ToJid(PHONE),
        preferences: { phone: PHONE },
      });
    });

    it('joins an existing lead with that number and retires the wrong one', async () => {
      const conv = await promotedWithWrongNumber();
      const [existing] = await db
        .insert(leads)
        .values({ userId, buyerJid: e164ToJid(PHONE), preferences: { beds: 3 } })
        .returning();
      await correct(conv.id);
      const rows = await db.select().from(leads);
      expect(rows.find((l) => l.id === existing!.id)).toMatchObject({
        conversationId: conv.id,
        preferences: { beds: 3 },
      });
      expect(rows.find((l) => l.id !== existing!.id)).toMatchObject({
        conversationId: null,
        mergedIntoLeadId: existing!.id,
      });
      // The owner of the wrong number must not be taken for this buyer.
      expect(rows.some((l) => l.buyerJid === e164ToJid(WRONG))).toBe(false);
    });

    it('never renumbers a lead another chat created', async () => {
      const conv = await ensureWebChatConversation({
        agentUserId: userId,
        listingId,
        sessionId: SESSION,
      });
      // Bob leaves his number in a chat opened later than this one.
      const bobs = await ensureWebChatConversation({
        agentUserId: userId,
        listingId,
        sessionId: '99999999-2222-3333-4444-555555555555',
      });
      await promoteWebChatConversation({
        conversationId: bobs.id,
        name: 'Bob',
        phoneE164: WRONG,
      });
      const [bob] = await db.select().from(leads);
      await promoteWebChatConversation({
        conversationId: conv.id,
        name: 'Buyer',
        phoneE164: WRONG,
      });
      await correct(conv.id);
      const rows = await db.select().from(leads);
      expect(rows).toHaveLength(2);
      expect(rows.find((l) => l.id === bob!.id)).toMatchObject({
        buyerJid: e164ToJid(WRONG),
        conversationId: bobs.id,
        mergedIntoLeadId: null,
        preferences: { phone: WRONG },
      });
      expect(rows.find((l) => l.id !== bob!.id)).toMatchObject({
        buyerJid: e164ToJid(PHONE),
        conversationId: conv.id,
      });
    });

    it('stops renumbering its own lead once the owner of the number uses it', async () => {
      const conv = await promotedWithWrongNumber();
      const bobs = await ensureWebChatConversation({
        agentUserId: userId,
        listingId,
        sessionId: '99999999-2222-3333-4444-555555555555',
      });
      await promoteWebChatConversation({
        conversationId: bobs.id,
        name: 'Bob',
        phoneE164: WRONG,
      });
      await correct(conv.id);
      const jids = (await db.select().from(leads)).map((l) => l.buyerJid);
      expect(jids.sort()).toEqual([e164ToJid(WRONG), e164ToJid(PHONE)].sort());
    });

    it('wakes a sleeping lead that already had the number', async () => {
      const conv = await promotedWithWrongNumber();
      const [existing] = await db
        .insert(leads)
        .values({ userId, buyerJid: e164ToJid(PHONE), dormantAt: new Date() })
        .returning();
      await correct(conv.id);
      const [now] = await db.select().from(leads).where(eq(leads.id, existing!.id));
      expect(now?.dormantAt).toBeNull();
      const events = await db
        .select()
        .from(leadEvents)
        .where(eq(leadEvents.leadId, existing!.id));
      expect(events.map((e) => e.kind)).toContain('woken');
    });

    it('keeps a lead whose merged twin holds the corrected number', async () => {
      const conv = await promotedWithWrongNumber();
      const [lead] = await db.select().from(leads);
      await db.insert(leads).values({
        userId,
        buyerJid: e164ToJid(PHONE),
        mergedIntoLeadId: lead!.id,
        mergedAt: new Date(),
      });
      await correct(conv.id);
      const open = (await db.select().from(leads)).filter((l) => !l.mergedIntoLeadId);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({
        id: lead!.id,
        conversationId: conv.id,
        preferences: { phone: PHONE },
      });
    });

    it('gives an older lead its WhatsApp thread back', async () => {
      const [thread] = await db
        .insert(conversations)
        .values({ userId, buyerJid: e164ToJid(WRONG), lastMessageAt: new Date() })
        .returning();
      const [stranger] = await db
        .insert(leads)
        .values({
          userId,
          conversationId: thread!.id,
          buyerJid: e164ToJid(WRONG),
          preferences: { beds: 2 },
          createdAt: new Date(Date.now() - 86_400_000),
        })
        .returning();
      const conv = await promotedWithWrongNumber();
      await correct(conv.id);
      const [after] = await db
        .select()
        .from(leads)
        .where(eq(leads.id, stranger!.id));
      expect(after!.conversationId).toBe(thread!.id);
      expect(after!.preferences.source).toBeUndefined();
      expect(after!.preferences.beds).toBe(2);
    });

    it('leaves alone an older lead the wrong number happened to match', async () => {
      const [stranger] = await db
        .insert(leads)
        .values({
          userId,
          buyerJid: e164ToJid(WRONG),
          preferences: { beds: 2 },
          createdAt: new Date(Date.now() - 86_400_000),
        })
        .returning();
      const conv = await promotedWithWrongNumber();
      await correct(conv.id);
      const rows = await db.select().from(leads);
      expect(rows.find((l) => l.id === stranger!.id)).toMatchObject({
        buyerJid: e164ToJid(WRONG),
        conversationId: null,
        mergedIntoLeadId: null,
      });
      expect(rows.find((l) => l.id !== stranger!.id)).toMatchObject({
        buyerJid: e164ToJid(PHONE),
        conversationId: conv.id,
      });
    });
  });
});
