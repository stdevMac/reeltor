import { describe, it, expect, afterEach } from 'vitest';
import { db } from '../src/client';
import {
  users,
  listings,
  listingPhotos,
  agentProfile,
  availabilityWindows,
  schedulingSettings,
  videos,
} from '../src/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { seedDemoAccount } from '../src/demo/seed-demo-account';
import { verifyDemoAccount } from '../src/demo/verify-demo-account';
import { CATALOGUE_AR } from '../src/demo/catalogue-ar';
import { isPubliclyServeable, excludeSamplesAndDrafts } from '../../listings/src/visibility';
import { resolveConversationListing } from '../../../apps/worker/src/messaging/listing-anchor';

const EMAIL = 'demo@reeltor.local';

async function cleanup() {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, EMAIL));
  if (u) await db.delete(users).where(eq(users.id, u.id)); // cascades children
}

describe('seedDemoAccount', () => {
  afterEach(cleanup);

  it('creates an isDemo user with the AR catalogue (non-sample, isDemo listings)', async () => {
    const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(u?.isDemo).toBe(true);

    const rows = await db.select().from(listings).where(eq(listings.userId, userId));
    expect(rows.length).toBe(CATALOGUE_AR.listings.length);
    for (const r of rows) {
      expect(r.isDemo).toBe(true);
      expect(r.isSample).toBe(false);
      expect(r.status).toBe('active');
      expect(r.isPublished).toBe(true);
      expect(r.publishedAt).toBeInstanceOf(Date);
      expect(r.operationType).toBe(
        r.slug.includes('alquiler') ? 'rent' : 'sale',
      );
    }
    const [prof] = await db.select().from(agentProfile).where(eq(agentProfile.userId, userId));
    expect(prof).toBeTruthy();
    const wins = await db.select().from(availabilityWindows).where(eq(availabilityWindows.userId, userId));
    expect(wins.length).toBe(CATALOGUE_AR.availability.length);
    const [sched] = await db.select().from(schedulingSettings).where(eq(schedulingSettings.userId, userId));
    expect(sched).toBeTruthy();
  });

  it('is idempotent — re-running keeps exactly one listing set', async () => {
    const a = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    const b = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    expect(a.userId).toBe(b.userId);
    const rows = await db.select().from(listings).where(eq(listings.userId, b.userId));
    expect(rows.length).toBe(CATALOGUE_AR.listings.length);
  });

  it('repairs a stale demo agent slug so /demo listings resolve', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: EMAIL, isDemo: true, locale: 'es-AR' })
      .returning();
    await db.insert(agentProfile).values({
      userId: u!.id,
      slug: 'legacy-demo-profile',
      displayName: 'Old Demo Profile',
    });

    const { userId } = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });

    const [prof] = await db.select().from(agentProfile).where(eq(agentProfile.userId, userId));
    expect(prof?.slug).toBe('reeltor-demo');
  });

  it('refuses to seed onto an existing NON-demo account that carries real data', async () => {
    // Guard against the prod incident: a mis-set DEMO_AGENT_EMAIL pointing at a
    // real agent must NOT flip is_demo / overwrite their profile. A personal
    // WhatsApp number marks the account as real.
    const REAL = 'real-collision@reeltor.local';
    const [u] = await db.insert(users).values({ email: REAL, isDemo: false, locale: 'es-AR' }).returning();
    try {
      await db.insert(agentProfile).values({
        userId: u!.id,
        slug: 'real-collision-acct',
        displayName: 'Real Agent',
        personalWhatsappE164: '+5491111111111',
      });
      await expect(
        seedDemoAccount({ email: REAL, catalogue: CATALOGUE_AR, assetExists: async () => true }),
      ).rejects.toThrow(/refusing to seed/i);
      // The guard threw BEFORE any mutation — the account is untouched.
      const [after] = await db.select().from(users).where(eq(users.id, u!.id));
      expect(after?.isDemo).toBe(false);
      const demoListings = await db
        .select()
        .from(listings)
        .where(and(eq(listings.userId, u!.id), eq(listings.isDemo, true)));
      expect(demoListings.length).toBe(0);
    } finally {
      await db.delete(users).where(eq(users.id, u!.id)); // cascades agentProfile
    }
  });

  it('seeds one ready video per language for every listing', async () => {
    const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    const vids = await db.select().from(videos).where(eq(videos.userId, userId));
    // 5 listings × 3 languages (es/en/pt).
    expect(vids.length).toBe(CATALOGUE_AR.listings.length * 3);
    for (const v of vids) {
      expect(v.status).toBe('ready');
      expect(['es', 'en', 'pt']).toContain(v.language);
      // Key is the per-language master and matches the row's tagged language.
      expect(v.outputMasterR2Key).toMatch(/^seed\/demo\/ar\/[^/]+\/(es|en|pt)\.mp4$/);
      expect(v.outputMasterR2Key).toContain(`/${v.language}.mp4`);
    }
  });

  it('refuses to seed when catalogue media is incomplete (no partial replace)', async () => {
    // First establish a complete demo set.
    const first = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    const before = await db.select().from(listings).where(eq(listings.userId, first.userId));
    expect(before.length).toBe(CATALOGUE_AR.listings.length);

    // pt assets "missing" → seed must fail BEFORE deleting existing rows.
    const assetExists = async (key: string) => !key.endsWith('/pt.mp4');
    await expect(
      seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists }),
    ).rejects.toThrow(/catalogue media incomplete/i);

    const after = await db.select().from(listings).where(eq(listings.userId, first.userId));
    expect(after.length).toBe(CATALOGUE_AR.listings.length);
    const vids = await db.select().from(videos).where(eq(videos.userId, first.userId));
    expect(vids.length).toBe(CATALOGUE_AR.listings.length * 3);
  });

  it('attaches listing_photos for every listing with unique positions and valid keys', async () => {
    const { userId } = await seedDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    const rows = await db.select().from(listings).where(eq(listings.userId, userId));
    const ids = rows.map((r) => r.id);
    const photos = await db
      .select()
      .from(listingPhotos)
      .where(inArray(listingPhotos.listingId, ids));

    for (const row of rows) {
      const attached = photos.filter((p) => p.listingId === row.id);
      expect(attached.length).toBeGreaterThan(0);
      const positions = attached.map((p) => p.orderIndex);
      expect(new Set(positions).size).toBe(positions.length);
      for (const p of attached) {
        expect(p.r2Key.trim().length).toBeGreaterThan(0);
        expect(p.r2Key).toMatch(/^seed\/demo\//);
      }
    }

    // No photo references a listing outside the demo set.
    const live = new Set(ids);
    expect(photos.every((p) => live.has(p.listingId))).toBe(true);

    const verified = await verifyDemoAccount({
      email: EMAIL,
      catalogue: CATALOGUE_AR,
      assetExists: async () => true,
    });
    expect(verified.ok).toBe(true);
  });

  it('seeds an enriched demo agent profile (bio, city, trust signals)', async () => {
    const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    const [prof] = await db.select().from(agentProfile).where(eq(agentProfile.userId, userId));
    expect(prof?.bio && prof.bio.length).toBeGreaterThan(20);
    expect(prof?.city).toBe('Buenos Aires');
    expect(prof?.specialty).toBeTruthy();
    expect((prof?.areasServed ?? []).length).toBeGreaterThan(0);
  });

  it('demo listings are hidden publicly but counted as active non-sample', async () => {
    const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists: async () => true });
    const [row] = await db.select().from(listings).where(eq(listings.userId, userId));
    expect(isPubliclyServeable(row!)).toBe(false); // hidden from /p, /v, sitemap
    // excludeSamplesAndDrafts now also excludes isDemo, so demo listings are NOT publicly queryable.
    const visible = await db.select().from(listings).where(and(eq(listings.userId, userId), excludeSamplesAndDrafts(listings)));
    expect(visible.length).toBe(0);
    const resolved = await resolveConversationListing(userId, row!.id);
    expect(resolved?.id).toBe(row!.id);
  });
});
