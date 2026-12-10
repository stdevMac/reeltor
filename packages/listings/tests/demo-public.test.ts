import { describe, it, expect, afterEach } from 'vitest';
import { db, users, listings, listingPhotos, agentProfile } from '@reeltor/db';
import { eq } from 'drizzle-orm';
import {
  DEMO_AGENT_SLUG,
  listDemoListings,
  getDemoListingBySlug,
  listDemoListingPhotos,
} from '../src/demo-public';

const DEMO_EMAIL = 'demo-public-demo@reeltor.local';
const REAL_EMAIL = 'demo-public-real@reeltor.local';

async function seedDemo() {
  const [u] = await db.insert(users).values({ email: DEMO_EMAIL, isDemo: true }).returning();
  await db.insert(agentProfile).values({
    userId: u!.id, slug: DEMO_AGENT_SLUG, displayName: 'Realtor Demo', languages: ['es'],
  });
  const [l] = await db
    .insert(listings)
    .values({ userId: u!.id, slug: 'dp-loft', status: 'active', isDemo: true, isSample: false, addressFull: 'Demo Loft 1' })
    .returning();
  await db.insert(listingPhotos).values({ listingId: l!.id, orderIndex: 0, r2Key: 'seed/p1.jpg', isPublic: true });
  return { userId: u!.id, listingId: l!.id };
}

afterEach(async () => {
  for (const email of [DEMO_EMAIL, REAL_EMAIL]) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (u) await db.delete(users).where(eq(users.id, u.id));
  }
});

describe('demo-public queries', () => {
  it('lists the demo account active listings', async () => {
    await seedDemo();
    const rows = await listDemoListings(DEMO_AGENT_SLUG);
    expect(rows.map((r) => r.slug)).toContain('dp-loft');
  });

  it('resolves a demo listing by slug', async () => {
    await seedDemo();
    const l = await getDemoListingBySlug(DEMO_AGENT_SLUG, 'dp-loft');
    expect(l?.slug).toBe('dp-loft');
  });

  it('returns demo listing photos in order', async () => {
    await seedDemo();
    const photos = await listDemoListingPhotos(DEMO_AGENT_SLUG, 'dp-loft');
    expect(photos[0]?.r2Key).toBe('seed/p1.jpg');
  });

  it('refuses to surface a NON-demo owner (cannot leak a real hidden listing)', async () => {
    const [u] = await db.insert(users).values({ email: REAL_EMAIL, isDemo: false }).returning();
    await db.insert(agentProfile).values({
      userId: u!.id, slug: 'not-a-demo', displayName: 'Real Agent', languages: ['es'],
    });
    await db.insert(listings).values({ userId: u!.id, slug: 'real-hidden', status: 'active', isDemo: true, addressFull: 'Real Hidden 1' });
    expect(await listDemoListings('not-a-demo')).toEqual([]);
    expect(await getDemoListingBySlug('not-a-demo', 'real-hidden')).toBeNull();
    expect(await listDemoListingPhotos('not-a-demo', 'real-hidden')).toEqual([]);
  });
});
