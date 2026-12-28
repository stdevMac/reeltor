import { beforeEach, describe, expect, it } from 'vitest';
import { agentProfile, db, listingPhotos, listings, users } from '@reeltor/db';

import { loadFeedBundle } from '../src/lib/feed-listing';
import { feedPhotoUrl } from '../src/lib/public-cover';
import { publicOrigin } from '../src/lib/public-url';

const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedAgent() {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  const slug = `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u.id, slug, displayName: 'Ana Lopez', market: 'AR',
  });
  return { userId: u.id, slug };
}

async function seedListing(
  userId: string,
  over: Partial<typeof listings.$inferInsert> = {},
) {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `unit-${rnd()}`,
      publicSlug: `pub-${rnd()}`,
      addressFull: 'Secret 123',
      addressPublicPart: 'Caballito',
      status: 'active',
      isPublished: true,
      priceCents: 12_000_000,
      currency: 'ARS',
      market: 'AR',
      ...over,
    })
    .returning();
  if (!l) throw new Error('seed listing failed');
  await db.insert(listingPhotos).values({
    listingId: l.id, r2Key: `photos/${l.id}.jpg`, orderIndex: 0, isPublic: true,
  });
  return l;
}

describe('loadFeedBundle', () => {
  let agent: { userId: string; slug: string };
  beforeEach(async () => {
    agent = await seedAgent();
  });

  it('returns null for an unknown agent slug', async () => {
    expect(await loadFeedBundle(`nobody-${rnd()}`)).toBeNull();
  });

  it('includes a published listing with an absolute public URL and photo URLs', async () => {
    const listing = await seedListing(agent.userId);
    const bundle = await loadFeedBundle(agent.slug);
    expect(bundle!.agent).toMatchObject({ slug: agent.slug, email: null, market: 'AR' });
    expect(bundle!.listings).toHaveLength(1);
    const fed = bundle!.listings[0]!;
    expect(fed.id).toBe(listing.id);
    expect(fed.publicUrl).toMatch(/\/p\/pub-/);
    expect(fed.photoUrls).toHaveLength(1);
    expect(fed.photoUrls[0]).toContain(
      `${publicOrigin()}/api/public/listings/${listing.id}/photos/`,
    );
    expect(fed.title).toBe('Caballito');
  });

  it('never leaks the private full address', async () => {
    await seedListing(agent.userId);
    const bundle = await loadFeedBundle(agent.slug);
    expect(JSON.stringify(bundle!.listings)).not.toContain('Secret 123');
  });

  it('excludes drafts, samples and demo listings', async () => {
    await seedListing(agent.userId, { status: 'draft', isPublished: false });
    await seedListing(agent.userId, { isSample: true });
    await seedListing(agent.userId, { isDemo: true });
    const bundle = await loadFeedBundle(agent.slug);
    expect(bundle!.listings).toHaveLength(0);
  });

  it('excludes sold and rented listings from portal feeds', async () => {
    await seedListing(agent.userId, { status: 'sold' });
    await seedListing(agent.userId, { status: 'rented' });
    const bundle = await loadFeedBundle(agent.slug);
    expect(bundle!.listings).toHaveLength(0);
  });

  it('uses the enhanced photo and leaves private photos out', async () => {
    const listing = await seedListing(agent.userId);
    const added = await db.insert(listingPhotos).values([
      { listingId: listing.id, r2Key: 'photos/raw.jpg', touchedUpR2Key: 'photos/enhanced.jpg', orderIndex: 1, isPublic: true },
      { listingId: listing.id, r2Key: 'photos/private.jpg', orderIndex: 2, isPublic: false },
    ]).returning();
    const bundle = await loadFeedBundle(agent.slug);
    const urls = bundle!.listings[0]!.photoUrls;
    expect(urls).toHaveLength(2);
    expect(urls[1]).toBe(
      publicOrigin() +
        feedPhotoUrl(listing.id, added[0]!.id, 'photos/enhanced.jpg'),
    );
  });

  it("uses the agent's market for a listing that has none", async () => {
    await seedListing(agent.userId, { market: null });
    const bundle = await loadFeedBundle(agent.slug);
    expect(bundle!.listings[0]!.market).toBe('AR');
  });

  it("never carries the agent's private title", async () => {
    await seedListing(agent.userId, { title: 'Divorce sale, take any offer' });
    const bundle = await loadFeedBundle(agent.slug);
    expect(bundle!.listings).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toContain('Divorce');
  });
});
