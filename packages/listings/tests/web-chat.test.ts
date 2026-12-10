import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  organizations,
  orgMembers,
  users,
} from '@reeltor/db';
import {
  __setBeforeWebConversationInsertForTests,
  createListing,
  ensureWebChatConversation,
} from '../src';

const SESSION = '11111111-2222-3333-4444-555555555555';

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

describe('ensureWebChatConversation', () => {
  let userId: string;
  let listingId: string;

  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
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

  afterEach(() => {
    __setBeforeWebConversationInsertForTests(null);
  });

  it('cannot leave a late Personal conversation when Team creation races the insert', async () => {
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setBeforeWebConversationInsertForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const conversationPromise = ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    await reachedBarrier;
    const organizationPromise = createOrganization({
      ownerUserId: userId,
      name: `Web transition ${rnd()}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    const [conversation, created] = await Promise.all([
      conversationPromise,
      organizationPromise,
    ]);
    const [persisted] = await db
      .select({ orgId: conversations.orgId })
      .from(conversations)
      .where(eq(conversations.id, conversation.id));
    expect(persisted?.orgId).toBe(created.org.id);
  });

  it('creates a hidden web conversation grounded to the listing (no lead yet)', async () => {
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    expect(conv.buyerJid).toBe(`web:${SESSION}`);
    expect(conv.channel).toBe('web');
    expect(conv.pendingContact).toBe(true);
    expect(conv.listingId).toBe(listingId);
    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.userId, userId));
    expect(leadRows).toHaveLength(0);
  });

  it('is idempotent per session', async () => {
    const a = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    const b = await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });
    expect(b.id).toBe(a.id);
  });

  it('copies the authoritative Team listing scope after the assigned agent switches to Personal', async () => {
    await db.delete(listings).where(eq(listings.id, listingId));
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Async Child Scope Team',
    });
    const [teamListing] = await db
      .insert(listings)
      .values({
        userId,
        orgId: org.id,
        slug: `team-public-${rnd()}`,
        addressFull: 'Team public listing',
      })
      .returning();
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, userId));

    const conversation = await ensureWebChatConversation({
      agentUserId: userId,
      listingId: teamListing!.id,
      sessionId: SESSION,
    });

    expect(conversation.orgId).toBe(org.id);
    expect(conversation.userId).toBe(userId);
  });

  it('does not reuse a Team conversation assigned to another agent with the same session key', async () => {
    await db.delete(listings).where(eq(listings.id, listingId));
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Conversation Assignment Team',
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
    const [firstListing, secondListing] = await db
      .insert(listings)
      .values([
        {
          userId,
          orgId: org.id,
          slug: `first-${rnd()}`,
          addressFull: 'First assignment',
        },
        {
          userId: second.userId,
          orgId: org.id,
          slug: `second-${rnd()}`,
          addressFull: 'Second assignment',
        },
      ])
      .returning();

    const first = await ensureWebChatConversation({
      agentUserId: userId,
      listingId: firstListing!.id,
      sessionId: SESSION,
    });
    await expect(
      ensureWebChatConversation({
        agentUserId: second.userId,
        listingId: secondListing!.id,
        sessionId: SESSION,
      }),
    ).rejects.toThrow(/assigned/i);

    const [unchanged] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, first.id));
    expect(unchanged?.userId).toBe(userId);
    expect(unchanged?.listingId).toBe(firstListing!.id);
  });

  it('does not reuse a stale session for another listing assigned to the same agent', async () => {
    const secondListing = await createListing(userId, {
      title: 'Palermo stale-session guard',
      status: 'active',
      addressFull: '2',
    });
    await ensureWebChatConversation({
      agentUserId: userId,
      listingId,
      sessionId: SESSION,
    });

    await expect(
      ensureWebChatConversation({
        agentUserId: userId,
        listingId: secondListing.id,
        sessionId: SESSION,
      }),
    ).rejects.toThrow(/listing/i);
  });
});
