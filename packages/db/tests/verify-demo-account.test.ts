import { describe, it, expect, afterEach } from 'vitest';
import { db } from '../src/client';
import { users, listings, listingPhotos, videos } from '../src/schema';
import { and, eq } from 'drizzle-orm';
import { seedDemoAccount } from '../src/demo/seed-demo-account';
import {
  formatDemoVerification,
  verifyDemoAccount,
} from '../src/demo/verify-demo-account';
import { CATALOGUE_AR } from '../src/demo/catalogue-ar';

const EMAIL = 'demo-verify@test.local';

async function cleanup() {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, EMAIL));
  if (u) await db.delete(users).where(eq(users.id, u.id));
}

describe('verifyDemoAccount', () => {
  afterEach(cleanup);

  it('passes after a complete seed with unique photo positions and all locale videos', async () => {
    await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });

    const result = await verifyDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });

    expect(result.ok).toBe(true);
    expect(result.listingCount).toBe(CATALOGUE_AR.listings.length);
    expect(result.photoCount).toBe(
      CATALOGUE_AR.listings.reduce((n, l) => n + l.photos.length, 0),
    );
    expect(result.videoCountByLanguage).toMatchObject({
      es: CATALOGUE_AR.listings.length,
      en: CATALOGUE_AR.listings.length,
      pt: CATALOGUE_AR.listings.length,
    });
    expect(result.failures).toEqual([]);
  });

  it('fails with listing/key context when an R2 object is missing', async () => {
    await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });

    const missingKey = CATALOGUE_AR.listings[0]!.photos[0]!;
    const result = await verifyDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async (key) => key !== missingKey,
    });

    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => f.key === missingKey && /missing/i.test(f.reason))).toBe(
      true,
    );
    expect(result.failures[0]?.listingSlug).toBe(CATALOGUE_AR.listings[0]!.slug);
  });

  it('fails when a listing has no attached photos', async () => {
    const { userId } = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(and(eq(listings.userId, userId), eq(listings.slug, CATALOGUE_AR.listings[0]!.slug)));
    await db.delete(listingPhotos).where(eq(listingPhotos.listingId, row!.id));

    const result = await verifyDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
    expect(result.ok).toBe(false);
    expect(
      result.failures.some(
        (f) => f.listingSlug === CATALOGUE_AR.listings[0]!.slug && /no listing_photos/i.test(f.reason),
      ),
    ).toBe(true);
  });

  it('fails when a locale video is missing', async () => {
    const { userId } = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(and(eq(listings.userId, userId), eq(listings.slug, CATALOGUE_AR.listings[1]!.slug)));
    await db
      .delete(videos)
      .where(and(eq(videos.listingId, row!.id), eq(videos.language, 'pt')));

    const result = await verifyDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
    expect(result.ok).toBe(false);
    expect(
      result.failures.some(
        (f) =>
          f.listingSlug === CATALOGUE_AR.listings[1]!.slug &&
          /missing ready video for language pt/i.test(f.reason),
      ),
    ).toBe(true);
  });

  it('fails on duplicate photo orderIndex positions', async () => {
    const { userId } = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(and(eq(listings.userId, userId), eq(listings.slug, CATALOGUE_AR.listings[0]!.slug)));
    const photos = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, row!.id));
    if (photos.length >= 2) {
      await db
        .update(listingPhotos)
        .set({ orderIndex: photos[0]!.orderIndex })
        .where(eq(listingPhotos.id, photos[1]!.id));
    }

    const result = await verifyDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
    expect(result.ok).toBe(false);
    expect(result.failures.some((f) => /duplicate photo orderIndex/i.test(f.reason))).toBe(true);
  });

  it('formatDemoVerification includes failure details', () => {
    const text = formatDemoVerification({
      ok: false,
      listingCount: 1,
      photoCount: 0,
      videoCountByLanguage: { es: 0 },
      failures: [{ listingSlug: 'demo-x', reason: 'no listing_photos attached', key: 'k' }],
    });
    expect(text).toContain('ok=false');
    expect(text).toContain('demo-x');
    expect(text).toContain('key=k');
  });
});
