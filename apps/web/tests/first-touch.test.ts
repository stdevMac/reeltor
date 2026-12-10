/**
 * Integration tests for the Track 5 firstTouchAction.
 *
 * Verifies:
 *  - The PRODUCT.md gate: a buyer in another agent's lead bank → 403.
 *  - Happy path: paired agent + own lead → durable outbound intent and
 *    conversations row commit together.
 *  - Disabled path: agent not paired → not_paired (409 in the route).
 *
 * Uses real local Postgres + real local Redis. Mocks `@/lib/ensure-user`
 * so each test can control which seeded user the action runs as.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq } from 'drizzle-orm';

// Lock env BEFORE importing modules that read it.
process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor';
import {
  agentProfile,
  changeMemberRole,
  conversations,
  createOrganization,
  db,
  jobOutbox,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  orgMembers,
  organizations,
  reassignAllFromAgent,
  users,
  whatsappSessions,
  type User,
} from '@reeltor/db';

// Per-test current user — flipped via setCurrentUser.
let currentUser: User | null = null;
function setCurrentUser(u: User | null): void {
  currentUser = u;
}

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('test: ensureUser called with no user');
    return currentUser;
  },
}));

// Imported AFTER the mock above so the action sees the mocked ensureUser.
import { firstTouchAction } from '../src/app/[locale]/app/listings/[id]/_actions';
import { __setBeforeFirstTouchIntentForTests } from '../src/app/[locale]/app/listings/[id]/_action-test-hooks';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<{
  user: User;
  agentId: string;
}> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed user failed');
  const [profile] = await db
    .insert(agentProfile)
    .values({
      userId: u.id,
      slug: `agent-${rnd()}`,
      displayName: 'Test Agent',
      personalWhatsappE164: '+5491155555555',
      languages: ['es-AR'],
    })
    .returning();
  if (!profile) throw new Error('seed profile failed');
  return { user: u, agentId: profile.id };
}

async function seedListing(userId: string, orgId: string | null = null) {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      orgId,
      slug: `lst-${rnd()}`,
      status: 'active',
      addressFull: 'Av. Santa Fe 1234, Recoleta, CABA',
      addressPublicPart: 'Recoleta, CABA',
      priceCents: 28_000_000,
      currency: 'USD',
      beds: 3,
      baths: 2,
    })
    .returning();
  if (!l) throw new Error('seed listing failed');
  return l;
}

async function seedLead(
  userId: string,
  buyerJid?: string,
  orgId: string | null = null,
) {
  const [le] = await db
    .insert(leads)
    .values({
      userId,
      orgId,
      conversationId: null,
      buyerJid: buyerJid ?? `5491${rnd().slice(0, 8)}@s.whatsapp.net`,
      state: 'qualified',
      preferences: { beds: 3, neighborhoods: ['Recoleta'] },
    })
    .returning();
  if (!le) throw new Error('seed lead failed');
  return le;
}

async function markPaired(userId: string): Promise<void> {
  await db
    .insert(whatsappSessions)
    .values({
      userId,
      workJid: `${rnd().slice(0, 8)}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: {
        workJid: `${rnd().slice(0, 8)}@s.whatsapp.net`,
        lastConnectedAt: new Date(),
        lastDisconnectReason: null,
      },
    });
}

async function clearAll(): Promise<void> {
  await db.delete(jobOutbox);
  await db.delete(matchScores);
  await db.delete(messages);
  await db.delete(leads);
  await db.delete(conversations);
  await db.delete(listingPhotos);
  await db.delete(listings);
  await db.delete(whatsappSessions);
  await db.delete(agentProfile);
  await db.delete(orgMembers);
  await db.delete(organizations);
  await db.delete(users);
}

describe('firstTouchAction (Track 5)', () => {
  beforeAll(async () => {});

  beforeEach(async () => {
    await clearAll();
    setCurrentUser(null);
    __setBeforeFirstTouchIntentForTests(null);
  });

  afterAll(async () => {
    await clearAll();
    __setBeforeFirstTouchIntentForTests(null);
  });

  it('rejects with unauthorized_lead when the lead belongs to another agent', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingA = await seedListing(a.user.id);
    // Lead owned by B
    const leadB = await seedLead(b.user.id);
    await markPaired(a.user.id);

    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadB.id,
      text: 'should not be allowed',
    });
    expect(result).toEqual({ ok: false, error: 'unauthorized_lead' });

    // And no conversation was created
    const rows = await db.select().from(conversations);
    expect(rows).toHaveLength(0);
  });

  it('rejects with unauthorized_listing when the listing belongs to another agent', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const listingB = await seedListing(b.user.id);
    const leadA = await seedLead(a.user.id);
    await markPaired(a.user.id);

    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingB.id,
      leadId: leadA.id,
      text: 'should not be allowed',
    });
    expect(result).toEqual({ ok: false, error: 'unauthorized_listing' });
  });

  it('rejects with not_paired when whatsapp_sessions has no workJid', async () => {
    const a = await seedAgent();
    const listingA = await seedListing(a.user.id);
    const leadA = await seedLead(a.user.id);
    // No markPaired() — session row absent
    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadA.id,
      text: 'connect WA first',
    });
    expect(result).toEqual({ ok: false, error: 'not_paired' });
  });

  it('rejects with not_paired when whatsapp_sessions has lastDisconnectReason set', async () => {
    const a = await seedAgent();
    const listingA = await seedListing(a.user.id);
    const leadA = await seedLead(a.user.id);
    await db
      .insert(whatsappSessions)
      .values({
        userId: a.user.id,
        workJid: 'x@s.whatsapp.net',
        lastConnectedAt: new Date(Date.now() - 3600_000),
        lastDisconnectReason: 'logged out remotely',
      });
    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadA.id,
      text: 'try again',
    });
    expect(result).toEqual({ ok: false, error: 'not_paired' });
  });

  it('rejects empty text', async () => {
    const a = await seedAgent();
    const listingA = await seedListing(a.user.id);
    const leadA = await seedLead(a.user.id);
    await markPaired(a.user.id);
    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadA.id,
      text: '   ',
    });
    expect(result).toEqual({ ok: false, error: 'empty_text' });
  });

  it('happy path: commits outbound intent + conversation and returns its id', async () => {
    const a = await seedAgent();
    const listingA = await seedListing(a.user.id);
    const leadA = await seedLead(a.user.id);
    await markPaired(a.user.id);

    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadA.id,
      text: 'Hola Ana — tengo un piso que encaja con lo que buscás.',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    const [intent] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `wa-first-touch_${result.conversationId}`));
    expect(intent?.payload).toMatchObject({
      userId: a.user.id,
      orgId: null,
      command: {
        kind: 'first_touch',
        buyerJid: leadA.buyerJid,
        conversationId: result.conversationId,
        listingId: listingA.id,
      },
    });

    const conv = await db.select().from(conversations);
    expect(conv).toHaveLength(1);
    expect(conv[0]?.listingId).toBe(listingA.id);
  });

  it('happy path (existing conversation): reuses the row and bumps lastMessageAt', async () => {
    const a = await seedAgent();
    const listingA = await seedListing(a.user.id);
    const leadA = await seedLead(a.user.id);
    await markPaired(a.user.id);

    // Pre-existing conversation for the same buyer, without a listing.
    const [preConv] = await db
      .insert(conversations)
      .values({
        userId: a.user.id,
        buyerJid: leadA.buyerJid,
        mode: 'auto',
        lastMessageAt: new Date(Date.now() - 60_000),
      })
      .returning();
    if (!preConv) throw new Error('seed conv failed');

    setCurrentUser(a.user);
    const result = await firstTouchAction({
      listingId: listingA.id,
      leadId: leadA.id,
      text: 'reuse conversation',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    expect(result.conversationId).toBe(preConv.id);

    const [after] = await db
      .select()
      .from(conversations)
      .where((t) => undefined as never)
      .catch(async () => {
        // Drizzle's where takes a builder; the test just wants the row back.
        return db.select().from(conversations);
      });
    // Simpler re-fetch:
    const conv = await db.select().from(conversations);
    expect(conv).toHaveLength(1);
    expect(conv[0]?.listingId).toBe(listingA.id);
    // Don't compare exact bump time — but it must be newer than the seeded value.
    expect(conv[0]!.lastMessageAt.getTime()).toBeGreaterThan(
      preConv.lastMessageAt.getTime(),
    );
    expect(after).toBeDefined();
  });

  it('demotion-before-intent creates no conversation or outbound intent', async () => {
    const owner = await seedAgent();
    const agent = await seedAgent();
    const { org } = await createOrganization({
      ownerUserId: owner.user.id,
      name: `First touch ${rnd()}`,
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: agent.user.id,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agent.user.id));
    const listing = await seedListing(agent.user.id, org.id);
    const lead = await seedLead(agent.user.id, undefined, org.id);
    await markPaired(agent.user.id);
    setCurrentUser(agent.user);

    let reached!: () => void;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    __setBeforeFirstTouchIntentForTests(async () => {
      reached();
      await released;
    });
    const pending = firstTouchAction({
      listingId: listing.id,
      leadId: lead.id,
      text: 'This must be fenced',
    });
    await barrier;
    await reassignAllFromAgent({
      orgId: org.id,
      fromUserId: agent.user.id,
      toUserId: owner.user.id,
    });
    await changeMemberRole({
      orgId: org.id,
      userId: agent.user.id,
      role: 'viewer',
      actorUserId: owner.user.id,
    });
    release();

    expect(await pending).toEqual({ ok: false, error: 'viewer_read_only' });
    expect(await db.select().from(conversations)).toHaveLength(0);
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
  });
});
