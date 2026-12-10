import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  listings,
  organizations,
  orgMembers,
  users,
} from '@reeltor/db';
import {
  countActiveListings,
  isActiveListingStatus,
  listingCapDecision,
  settleActiveListingSlot,
  LISTING_CAP_LOCK_NAMESPACE,
} from './listing-cap';

function rnd(): string { return Math.random().toString(36).slice(2); }
const seededOrgIds: string[] = [];

async function resetWorkspaces(): Promise<void> {
  await db.delete(listings);
  if (seededOrgIds.length === 0) return;
  await db.delete(orgMembers).where(inArray(orgMembers.orgId, seededOrgIds));
  await db.delete(organizations).where(inArray(organizations.id, seededOrgIds));
  seededOrgIds.length = 0;
}
async function seedAgent(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}
async function seedListing(userId: string, status: string): Promise<void> {
  await db.insert(listings).values({
    userId, slug: rnd(), addressFull: '123 Main St', status: status as never,
  });
}
async function seedTeam(
  members: Array<{ userId: string; role: 'manager' | 'agent' | 'viewer' }>,
): Promise<string> {
  const ownerId = members[0]!.userId;
  const [org] = await db.insert(organizations).values({
    name: 'Cap Team',
    slug: `cap-${rnd()}`,
    ownerUserId: ownerId,
  }).returning();
  if (!org) throw new Error('org seed failed');
  seededOrgIds.push(org.id);
  for (const m of members) {
    await db.insert(orgMembers).values({
      orgId: org.id, userId: m.userId, role: m.role, status: 'active',
    });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, m.userId));
  }
  return org.id;
}
async function seedOrgListing(
  userId: string, orgId: string, status: string,
): Promise<string> {
  const [row] = await db.insert(listings).values({
    userId, orgId, slug: rnd(), addressFull: 'Team St', status: status as never,
  }).returning({ id: listings.id });
  if (!row) throw new Error('listing seed failed');
  return row.id;
}
async function fillActive(
  userId: string, orgId: string | null, count: number,
): Promise<void> {
  await db.insert(listings).values(
    Array.from({ length: count }, () => ({
      userId, orgId, slug: rnd(), addressFull: 'Filler', status: 'active' as const,
    })),
  );
}
async function statusOf(listingId: string): Promise<string> {
  const [row] = await db
    .select({ status: listings.status })
    .from(listings)
    .where(eq(listings.id, listingId));
  return row?.status ?? 'missing';
}

describe('listingCapDecision — optional cap, non-slot statuses free', () => {
  it('blocks at the cap for a slot-occupying create', () => {
    expect(listingCapDecision(25, 'active', 25)).toEqual({ allowed: false, cap: 25, used: 25 });
  });
  it('allows just under the cap and allows unlimited when cap is null', () => {
    expect(listingCapDecision(24, 'active', 25)).toEqual({ allowed: true });
    expect(listingCapDecision(999, 'active', null)).toEqual({ allowed: true });
  });
  it('never blocks a draft or terminal create regardless of count', () => {
    expect(listingCapDecision(999, 'draft', 25)).toEqual({ allowed: true });
    expect(listingCapDecision(999, 'sold', 25)).toEqual({ allowed: true });
    expect(listingCapDecision(999, 'rented', 25)).toEqual({ allowed: true });
  });
  it('treats pending and held as slot-occupying', () => {
    expect(isActiveListingStatus('active')).toBe(true);
    expect(isActiveListingStatus('pending')).toBe(true);
    expect(isActiveListingStatus('held')).toBe(true);
    expect(isActiveListingStatus('draft')).toBe(false);
    expect(isActiveListingStatus('sold')).toBe(false);
    expect(isActiveListingStatus('rented')).toBe(false);
  });
});

afterAll(resetWorkspaces);

describe('countActiveListings — counts genuinely-active inventory only', () => {
  beforeEach(resetWorkspaces);
  it('counts active/pending/held and excludes drafts AND terminal sold/rented', async () => {
    const userId = await seedAgent();
    await seedListing(userId, 'active');
    await seedListing(userId, 'pending');
    await seedListing(userId, 'held');
    await seedListing(userId, 'draft');
    await seedListing(userId, 'draft');
    await seedListing(userId, 'sold');
    await seedListing(userId, 'rented');
    expect(await countActiveListings(userId)).toBe(3);
  });
});

describe('settleActiveListingSlot — the authoritative cap gate', () => {
  beforeEach(resetWorkspaces);

  it('demotes the row when the workspace already holds its full cap', async () => {
    const userId = await seedAgent();
    await fillActive(userId, null, 25);
    const [row] = await db.insert(listings).values({
      userId, slug: rnd(), addressFull: 'Twenty sixth', status: 'active',
    }).returning({ id: listings.id });

    const settlement = await settleActiveListingSlot({
      userId, listingId: row!.id, cap: 25, fallbackStatus: 'draft',
    });

    expect(settlement).toEqual({ demoted: true, cap: 25, used: 25 });
    expect(await statusOf(row!.id)).toBe('draft');
    expect(await countActiveListings(userId)).toBe(25);
  });

  it('keeps the row when a slot is still free or cap is null', async () => {
    const userId = await seedAgent();
    await fillActive(userId, null, 24);
    const [row] = await db.insert(listings).values({
      userId, slug: rnd(), addressFull: 'Twenty fifth', status: 'active',
    }).returning({ id: listings.id });

    expect(await settleActiveListingSlot({
      userId, listingId: row!.id, cap: 25, fallbackStatus: 'draft',
    })).toEqual({ demoted: false });
    expect(await statusOf(row!.id)).toBe('active');
  });

  it('reverts to the caller-supplied previous status, not blindly to draft', async () => {
    const userId = await seedAgent();
    await fillActive(userId, null, 25);
    const [row] = await db.insert(listings).values({
      userId, slug: rnd(), addressFull: 'Closed deal', status: 'held',
    }).returning({ id: listings.id });

    await settleActiveListingSlot({
      userId, listingId: row!.id, cap: 25, fallbackStatus: 'sold',
    });

    expect(await statusOf(row!.id)).toBe('sold');
  });

  it('refuses a fallback that would itself occupy a slot', async () => {
    const userId = await seedAgent();
    await expect(settleActiveListingSlot({
      userId,
      listingId: '00000000-0000-4000-8000-000000000001',
      cap: 25,
      fallbackStatus: 'active',
    })).rejects.toThrow(/must not occupy a slot/);
  });

  it('is a no-op for a row that is no longer active (retry-safe)', async () => {
    const userId = await seedAgent();
    await fillActive(userId, null, 25);
    const [row] = await db.insert(listings).values({
      userId, slug: rnd(), addressFull: 'Already settled', status: 'draft',
    }).returning({ id: listings.id });

    expect(await settleActiveListingSlot({
      userId, listingId: row!.id, cap: 25, fallbackStatus: 'draft',
    })).toEqual({ demoted: false });
    expect(await statusOf(row!.id)).toBe('draft');
  });

  it('spends ONE org-wide cap across seats', async () => {
    const ownerId = await seedAgent();
    const memberId = await seedAgent();
    const orgId = await seedTeam([
      { userId: ownerId, role: 'manager' },
      { userId: memberId, role: 'agent' },
    ]);
    await fillActive(ownerId, orgId, 10);
    const extra = await seedOrgListing(memberId, orgId, 'active');

    const settlement = await settleActiveListingSlot({
      userId: memberId, listingId: extra, cap: 10, fallbackStatus: 'draft',
    });

    expect(settlement).toEqual({ demoted: true, cap: 10, used: 10 });
    expect(await statusOf(extra)).toBe('draft');
  });

  it('cannot settle while another transaction holds the org cap lock', async () => {
    const ownerId = await seedAgent();
    const memberId = await seedAgent();
    const orgId = await seedTeam([
      { userId: ownerId, role: 'manager' },
      { userId: memberId, role: 'agent' },
    ]);
    const listingId = await seedOrgListing(memberId, orgId, 'active');

    let lockTaken!: () => void;
    const taken = new Promise<void>((resolve) => { lockTaken = resolve; });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });

    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${LISTING_CAP_LOCK_NAMESPACE}, hashtext(${orgId}))`,
      );
      lockTaken();
      await held;
    });
    await taken;

    let finished = false;
    const settlement = settleActiveListingSlot({
      userId: memberId, listingId, cap: 10, fallbackStatus: 'draft',
    }).then((result) => { finished = true; return result; });

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(finished).toBe(false);

    release();
    await holder;
    expect(await settlement).toEqual({ demoted: false });
    expect(await statusOf(listingId)).toBe('active');
  });
});
