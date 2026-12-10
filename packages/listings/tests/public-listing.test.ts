import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { agentProfile, db, listings, users, type Listing } from '@reeltor/db';
import { getListingPublicBySlug, listPublicListings } from '../src/services';
import {
  excludeSamplesAndDrafts,
  isPublicListingVisible,
  isPubliclyServeable,
} from '../src/visibility';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<{ userId: string; agentSlug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  const agentSlug = `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: agentSlug,
    displayName: 'Demo',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR'],
  });
  return { userId: u.id, agentSlug };
}

async function seedUser(): Promise<string> {
  const { userId } = await seedAgent();
  return userId;
}

// Minimal Listing-shaped factory for the pure predicate. Only the fields the
// predicate reads need realistic values; the rest are filler.
function makeListing(overrides: Partial<Listing>): Listing {
  return {
    isSample: false,
    isPublished: true,
    status: 'active',
    ...overrides,
  } as Listing;
}

describe('isPubliclyServeable', () => {
  it('returns true for an active, non-sample listing', () => {
    expect(isPubliclyServeable(makeListing({}))).toBe(true);
  });

  it('returns false when the listing is a sample', () => {
    expect(isPubliclyServeable(makeListing({ isSample: true }))).toBe(false);
  });

  it('returns false when the listing is not published', () => {
    expect(isPubliclyServeable(makeListing({ isPublished: false }))).toBe(false);
  });

  it('returns false when the status is draft', () => {
    expect(isPubliclyServeable(makeListing({ status: 'draft' }))).toBe(false);
  });

  it('returns false for every non-active status', () => {
    for (const status of ['draft', 'pending', 'sold', 'rented', 'held'] as const) {
      expect(
        isPubliclyServeable(makeListing({ status })),
        `status "${status}" must not be publicly serveable`,
      ).toBe(false);
    }
  });

  it('treats isDemo listings as NOT publicly serveable even when active', () => {
    expect(isPubliclyServeable({ isSample: false, isDemo: true, isPublished: true, status: 'active' })).toBe(false);
  });

  it('keeps active non-sample non-demo listings publicly serveable', () => {
    expect(isPubliclyServeable({ isSample: false, isDemo: false, isPublished: true, status: 'active' })).toBe(true);
  });
});

describe('isPublicListingVisible', () => {
  it('allows published sold/rented archive pages without making them serveable', () => {
    expect(isPublicListingVisible(makeListing({ status: 'sold' }))).toBe(true);
    expect(isPublicListingVisible(makeListing({ status: 'rented' }))).toBe(true);
    expect(isPubliclyServeable(makeListing({ status: 'sold' }))).toBe(false);
  });

  it('rejects unpublished rows regardless of status', () => {
    expect(isPublicListingVisible(makeListing({ status: 'active', isPublished: false }))).toBe(false);
    expect(isPublicListingVisible(makeListing({ status: 'sold', isPublished: false }))).toBe(false);
  });
});

describe('excludeSamplesAndDrafts', () => {
  beforeEach(async () => {
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('filters a real query down to active, non-sample listings', async () => {
    const userId = await seedUser();

    await db.insert(listings).values([
      // serveable
      { userId, slug: `active-${rnd()}`, addressFull: 'A', status: 'active', isPublished: true, isSample: false },
      // active non-sample but unpublished -> excluded
      { userId, slug: `unpublished-${rnd()}`, addressFull: 'U', status: 'active', isPublished: false, isSample: false },
      // sample but active -> excluded
      { userId, slug: `sample-${rnd()}`, addressFull: 'B', status: 'active', isPublished: true, isSample: true },
      // active non-sample but draft -> excluded
      { userId, slug: `draft-${rnd()}`, addressFull: 'C', status: 'draft', isPublished: true, isSample: false },
      // active non-sample but sold -> excluded
      { userId, slug: `sold-${rnd()}`, addressFull: 'D', status: 'sold', isPublished: true, isSample: false },
    ]);

    const rows = await db
      .select()
      .from(listings)
      .where(and(eq(listings.userId, userId), excludeSamplesAndDrafts(listings)));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('active');
    expect(rows[0]?.isSample).toBe(false);
    // Cross-check: every returned row passes the pure predicate too.
    for (const row of rows) {
      expect(isPubliclyServeable(row)).toBe(true);
    }
  });
});

describe('public storefront loaders', () => {
  beforeEach(async () => {
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('hides isDemo listings from storefront list and detail pages', async () => {
    const { userId, agentSlug } = await seedAgent();
    await db.insert(listings).values([
      {
        userId,
        slug: `real-${rnd()}`,
        addressFull: 'Real listing',
        status: 'active',
        isPublished: true,
        isDemo: false,
      },
      {
        userId,
        slug: 'demo-public-storefront',
        addressFull: 'Demo listing',
        status: 'active',
        isPublished: true,
        isDemo: true,
      },
    ]);

    const list = await listPublicListings(agentSlug);
    expect(list.map((l) => l.slug)).not.toContain('demo-public-storefront');
    expect(await getListingPublicBySlug(agentSlug, 'demo-public-storefront')).toBeNull();
  });
});
