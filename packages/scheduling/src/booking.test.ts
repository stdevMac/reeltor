import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, it, expect } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import {
  createOrganization,
  db,
  listings,
  organizations,
  orgMembers,
  resolveWorkspaceScope,
  users,
  viewings,
} from '@reeltor/db';
import {
  requestViewing,
  __setBeforeViewingInsertForTests,
  countBuyerPendingHolds,
  countAgentPendingHolds,
  approveViewing,
  MAX_AGENT_PENDING_HOLDS,
  MAX_BUYER_PENDING_HOLDS,
} from './booking';

async function cleanupSchedulingFixtures(): Promise<void> {
  const seeded = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, '%@t.io'));
  const userIds = seeded.map((row) => row.id);
  if (userIds.length === 0) return;
  await db.delete(viewings).where(inArray(viewings.userId, userIds));
  await db.delete(listings).where(inArray(listings.userId, userIds));
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(inArray(users.id, userIds));
  await db.delete(orgMembers).where(inArray(orgMembers.userId, userIds));
  await db
    .delete(organizations)
    .where(inArray(organizations.ownerUserId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
}

afterAll(cleanupSchedulingFixtures);
afterEach(() => {
  __setBeforeViewingInsertForTests(null);
});

async function newUser(): Promise<string> {
  const rows = await db
    .insert(users)
    .values({ email: `r-${randomUUID()}@t.io` })
    .returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!.id;
}

describe('requestViewing', () => {
  it('rolls back the hold when its transactional notification intent fails', async () => {
    const userId = await newUser();
    const startAt = new Date('2029-06-08T17:00:00Z');

    await expect(
      requestViewing({
        userId,
        listingId: null,
        conversationId: null,
        buyerJid: null,
        buyerName: 'Ana',
        buyerWhatsappE164: '+5491150000088',
        startAt,
        endAt: new Date('2029-06-08T17:30:00Z'),
        source: 'public_page',
        holdExpiryHours: 24,
        onCreated: async () => {
          throw new Error('notification intent insert failed');
        },
      }),
    ).rejects.toThrow('notification intent insert failed');

    expect(
      await db
        .select({ id: viewings.id })
        .from(viewings)
        .where(eq(viewings.userId, userId)),
    ).toHaveLength(0);
  });

  it('cannot leave a late Personal viewing when Team creation races the insert', async () => {
    const userId = await newUser();
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    __setBeforeViewingInsertForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const viewingPromise = requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'Ana',
      buyerWhatsappE164: '+5491150000077',
      startAt: new Date('2028-06-08T17:00:00Z'),
      endAt: new Date('2028-06-08T17:30:00Z'),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    await reachedBarrier;
    const organizationPromise = createOrganization({
      ownerUserId: userId,
      name: `Viewing transition ${userId}`,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    const [viewing, created] = await Promise.all([
      viewingPromise,
      organizationPromise,
    ]);
    expect(viewing.ok).toBe(true);
    if (!viewing.ok) throw new Error(viewing.reason);
    const [persisted] = await db
      .select({ orgId: viewings.orgId })
      .from(viewings)
      .where(eq(viewings.id, viewing.viewing.id));
    expect(persisted?.orgId).toBe(created.org.id);
  });
  it('copies authoritative Team scope from the listing when creating a public hold', async () => {
    const userId = await newUser();
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Scoped Booking Team',
    });
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        orgId: org.id,
        slug: `scoped-booking-${randomUUID()}`,
        addressFull: 'Scoped booking listing',
      })
      .returning();
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, userId));

    const res = await requestViewing({
      userId,
      listingId: listing!.id,
      conversationId: null,
      buyerJid: null,
      buyerName: 'Ana',
      buyerWhatsappE164: '+5491150000099',
      startAt: new Date('2027-06-08T17:00:00Z'),
      endAt: new Date('2027-06-08T17:30:00Z'),
      source: 'public_page',
      holdExpiryHours: 24,
    });

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.viewing.orgId).toBe(org.id);
  });

  it('creates a pending hold', async () => {
    const userId = await newUser();
    const res = await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'Ana',
      buyerWhatsappE164: '+5491150000000',
      startAt: new Date('2026-06-08T17:00:00Z'),
      endAt: new Date('2026-06-08T17:30:00Z'),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.viewing.status).toBe('pending');
  });

  it('rejects an overlapping hold for the same agent (exclusion constraint)', async () => {
    const userId = await newUser();
    const base = {
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'X',
      buyerWhatsappE164: '+5491150000001',
      source: 'public_page' as const,
      holdExpiryHours: 24,
    };
    const a = await requestViewing({
      ...base,
      startAt: new Date('2026-06-09T17:00:00Z'),
      endAt: new Date('2026-06-09T17:30:00Z'),
    });
    expect(a.ok).toBe(true);
    const b = await requestViewing({
      ...base,
      startAt: new Date('2026-06-09T17:15:00Z'),
      endAt: new Date('2026-06-09T17:45:00Z'),
    });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toBe('slot_taken');
  });

  // L33: the DB EXCLUDE constraint only blocks OVERLAP. Two adjacent viewings
  // (back-to-back, no gap) leave the agent zero travel buffer. With bufferMin
  // set, requestViewing must reject a hold that lands within bufferMin of an
  // already-booked viewing even though the intervals don't overlap. This is an
  // application-level check so it holds independent of the (db:push-absent)
  // EXCLUDE constraint.
  it('rejects a non-overlapping hold that lands within bufferMin of a booked viewing', async () => {
    const userId = await newUser();
    const base = {
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'X',
      buyerWhatsappE164: '+5491150000002',
      source: 'public_page' as const,
      holdExpiryHours: 24,
      bufferMin: 30,
    };
    // Booked 17:00–17:30. Next hold 17:45–18:15 does NOT overlap (15-min gap)
    // but is inside the 30-min buffer → must be rejected.
    const a = await requestViewing({
      ...base,
      startAt: new Date('2026-06-10T17:00:00Z'),
      endAt: new Date('2026-06-10T17:30:00Z'),
    });
    expect(a.ok).toBe(true);
    const b = await requestViewing({
      ...base,
      startAt: new Date('2026-06-10T17:45:00Z'),
      endAt: new Date('2026-06-10T18:15:00Z'),
    });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toBe('slot_taken');
  });

  it('allows a hold that clears bufferMin from a booked viewing', async () => {
    const userId = await newUser();
    const base = {
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'X',
      buyerWhatsappE164: '+5491150000003',
      source: 'public_page' as const,
      holdExpiryHours: 24,
      bufferMin: 30,
    };
    const a = await requestViewing({
      ...base,
      startAt: new Date('2026-06-11T17:00:00Z'),
      endAt: new Date('2026-06-11T17:30:00Z'),
    });
    expect(a.ok).toBe(true);
    // 18:00 start = exactly 30 min after the 17:30 end → buffer satisfied.
    const b = await requestViewing({
      ...base,
      startAt: new Date('2026-06-11T18:00:00Z'),
      endAt: new Date('2026-06-11T18:30:00Z'),
    });
    expect(b.ok).toBe(true);
  });

  it('still books back-to-back viewings when bufferMin is 0 (or omitted)', async () => {
    const userId = await newUser();
    const base = {
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'X',
      buyerWhatsappE164: '+5491150000004',
      source: 'public_page' as const,
      holdExpiryHours: 24,
    };
    const a = await requestViewing({
      ...base,
      startAt: new Date('2026-06-12T17:00:00Z'),
      endAt: new Date('2026-06-12T17:30:00Z'),
    });
    expect(a.ok).toBe(true);
    // Adjacent (no gap) with no buffer → fine.
    const b = await requestViewing({
      ...base,
      startAt: new Date('2026-06-12T17:30:00Z'),
      endAt: new Date('2026-06-12T18:00:00Z'),
    });
    expect(b.ok).toBe(true);
  });
});

describe('countBuyerPendingHolds (M8)', () => {
  const now = new Date('2026-06-20T00:00:00Z');
  const future = (h: number) => new Date(now.getTime() + h * 3.6e6);

  it("counts only this buyer's future pending holds, matched by E.164 or conversation", async () => {
    const userId = await newUser();
    const buyer = '+5491150001111';
    // Two pending future holds for our buyer (far enough apart to clear overlap).
    await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'A',
      buyerWhatsappE164: buyer,
      startAt: future(48),
      endAt: future(48.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'A',
      buyerWhatsappE164: buyer,
      startAt: future(72),
      endAt: future(72.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    // A DIFFERENT buyer's pending hold must NOT count toward ours.
    await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'B',
      buyerWhatsappE164: '+5491150002222',
      startAt: future(96),
      endAt: future(96.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });

    expect(
      await countBuyerPendingHolds(userId, { buyerWhatsappE164: buyer }, now),
    ).toBe(2);
    expect(
      await countBuyerPendingHolds(
        userId,
        { buyerWhatsappE164: '+5491150002222' },
        now,
      ),
    ).toBe(1);
    // No identity to key on → never caps.
    expect(await countBuyerPendingHolds(userId, {}, now)).toBe(0);
  });

  it('does not count holds that are no longer pending (approved/confirmed)', async () => {
    const userId = await newUser();
    const buyer = '+5491150003333';
    const r = await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'A',
      buyerWhatsappE164: buyer,
      startAt: future(48),
      endAt: future(48.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    expect(r.ok).toBe(true);
    if (r.ok)
      await approveViewing(r.viewing.id, await resolveWorkspaceScope(userId));
    expect(
      await countBuyerPendingHolds(userId, { buyerWhatsappE164: buyer }, now),
    ).toBe(0);
  });

  it('does not count past pending holds (endAt < now)', async () => {
    const userId = await newUser();
    const buyer = '+5491150004444';
    // Insert a pending hold in the past directly (requestViewing's overlap
    // pre-check is irrelevant; we just need a stale pending row).
    await db.insert(viewings).values({
      userId,
      status: 'pending',
      source: 'public_page',
      buyerWhatsappE164: buyer,
      startAt: new Date(now.getTime() - 5 * 3.6e6),
      endAt: new Date(now.getTime() - 4.5 * 3.6e6),
    });
    expect(
      await countBuyerPendingHolds(userId, { buyerWhatsappE164: buyer }, now),
    ).toBe(0);
  });
});

describe('countAgentPendingHolds (SEC-02)', () => {
  const now = new Date('2026-07-01T00:00:00Z');
  const future = (h: number) => new Date(now.getTime() + h * 3.6e6);

  it("counts all buyers' future pending holds for one agent", async () => {
    const userId = await newUser();
    await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'A',
      buyerWhatsappE164: '+5491150005001',
      startAt: future(48),
      endAt: future(48.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'B',
      buyerWhatsappE164: '+5491150005002',
      startAt: future(72),
      endAt: future(72.5),
      source: 'public_page',
      holdExpiryHours: 24,
    });
    expect(await countAgentPendingHolds(userId, now)).toBe(2);
  });

  it('requestViewing rejects when agent hold ceiling is hit', async () => {
    const userId = await newUser();
    // requestViewing uses real Date.now() for the agent-hold ceiling, so seed
    // holds far enough into the future that they still count as active.
    const base = Date.now() + 48 * 3.6e6;
    for (let i = 0; i < MAX_AGENT_PENDING_HOLDS; i++) {
      const start = new Date(base + i * 2 * 3.6e6);
      const end = new Date(start.getTime() + 30 * 60_000);
      await db.insert(viewings).values({
        userId,
        status: 'pending',
        source: 'public_page',
        buyerWhatsappE164: `+54911500${String(6000 + i).padStart(5, '0')}`,
        startAt: start,
        endAt: end,
      });
    }
    const overflowStart = new Date(base + MAX_AGENT_PENDING_HOLDS * 3 * 3.6e6);
    const overflowEnd = new Date(overflowStart.getTime() + 30 * 60_000);
    const res = await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'Overflow',
      buyerWhatsappE164: '+5491150099999',
      startAt: overflowStart,
      endAt: overflowEnd,
      source: 'public_page',
      holdExpiryHours: 24,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('agent_holds_full');
  });

  it('requestViewing rejects when the same buyer already holds the cap', async () => {
    const userId = await newUser();
    const e164 = '+5491150012345';
    const base = Date.now() + 48 * 3.6e6;
    for (let i = 0; i < MAX_BUYER_PENDING_HOLDS; i++) {
      const start = new Date(base + i * 2 * 3.6e6);
      const end = new Date(start.getTime() + 30 * 60_000);
      await db.insert(viewings).values({
        userId,
        status: 'pending',
        source: 'public_page',
        buyerWhatsappE164: e164,
        startAt: start,
        endAt: end,
      });
    }
    const overflowStart = new Date(base + MAX_BUYER_PENDING_HOLDS * 3 * 3.6e6);
    const overflowEnd = new Date(overflowStart.getTime() + 30 * 60_000);
    const res = await requestViewing({
      userId,
      listingId: null,
      conversationId: null,
      buyerJid: null,
      buyerName: 'Same buyer',
      buyerWhatsappE164: e164,
      startAt: overflowStart,
      endAt: overflowEnd,
      source: 'public_page',
      holdExpiryHours: 24,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('buyer_holds_full');
  });
});
