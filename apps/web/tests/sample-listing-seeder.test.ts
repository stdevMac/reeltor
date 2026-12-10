import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Lock env BEFORE importing modules that read it (mirrors _setup.ts).
process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor';
process.env.AUTH_SECRET ??= 'test-secret-at-least-32-characters-long';
process.env.STRIPE_SECRET_KEY ??= 'sk_test_placeholder';
process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_placeholder';
process.env.STRIPE_PRICE_SOLO_MONTHLY ??= 'price_solo_monthly_test';
process.env.STRIPE_PRICE_SOLO_ANNUAL ??= 'price_solo_annual_test';
process.env.STRIPE_PRICE_PRO_MONTHLY ??= 'price_pro_monthly_test';
process.env.STRIPE_PRICE_PRO_ANNUAL ??= 'price_pro_annual_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_SMALL ??= 'price_topup_video_small_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_MEDIUM ??= 'price_topup_video_medium_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_LARGE ??= 'price_topup_video_large_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_SMALL ??= 'price_topup_image_small_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_MEDIUM ??= 'price_topup_image_medium_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_LARGE ??= 'price_topup_image_large_test';
process.env.STRIPE_PRICE_TOPUP_CONV_SMALL ??= 'price_topup_conv_small_test';
process.env.STRIPE_PRICE_TOPUP_CONV_MEDIUM ??= 'price_topup_conv_medium_test';
process.env.STRIPE_PRICE_TOPUP_CONV_LARGE ??= 'price_topup_conv_large_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  conversations,
  messages,
  organizations,
  orgMembers,
  users,
  videos,
  lockWorkspaceTransition,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import { listPublicListings, upsertAgentProfile } from '@reeltor/listings';

import { seed, seedSilent } from '../src/lib/sample-listing-seeder';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function freshUser(): Promise<{ id: string }> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@sample-seed-test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return { id: u.id };
}

async function countSamples(userId: string): Promise<number> {
  const rows = await db
    .select({ id: listings.id })
    .from(listings)
    .where(and(eq(listings.userId, userId), eq(listings.isSample, true)));
  return rows.length;
}

const transitionOrgIds: string[] = [];
const transitionUserIds: string[] = [];

async function holdTeamTransition(userId: string) {
  const orgId = randomUUID();
  transitionOrgIds.push(orgId);
  transitionUserIds.push(userId);
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const acquired = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const done = db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await tx.insert(organizations).values({
      id: orgId,
      ownerUserId: userId,
      name: 'Sample seed transition',
      slug: `sample-seed-transition-${orgId}`,
    });
    await tx.insert(orgMembers).values({
      orgId,
      userId,
      role: 'manager',
      status: 'active',
    });
    await tx
      .update(users)
      .set({ activeOrgId: orgId })
      .where(eq(users.id, userId));
    await tx
      .update(listings)
      .set({ orgId })
      .where(and(eq(listings.userId, userId), sql`${listings.orgId} IS NULL`));
    await tx
      .update(videos)
      .set({ orgId })
      .where(and(eq(videos.userId, userId), sql`${videos.orgId} IS NULL`));
    ready(session!.pid);
    await released;
  });
  return { orgId, pid: await acquired, release, done };
}

async function waitUntilBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for a session blocked by ${blockerPid}`);
}

describe('sample-listing-seeder', () => {
  beforeEach(async () => {
    // Scrub in FK-safe order. Other suites in this repo follow the
    // same pattern (see onboarding.test.ts); we only delete rows tied
    // to the test users we create.
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(videos);
    await db.delete(agentProfile);
  });

  afterEach(async () => {
    const userIds = transitionUserIds.splice(0);
    const orgIds = transitionOrgIds.splice(0);
    if (orgIds.length === 0) return;
    const ownedListings = await db
      .select({ id: listings.id })
      .from(listings)
      .where(inArray(listings.userId, userIds));
    const listingIds = ownedListings.map((row) => row.id);
    if (listingIds.length > 0) {
      await db
        .delete(listingPhotos)
        .where(inArray(listingPhotos.listingId, listingIds));
    }
    await db.delete(videos).where(inArray(videos.userId, userIds));
    await db.delete(listings).where(inArray(listings.userId, userIds));
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(inArray(users.id, userIds));
    await db.delete(orgMembers).where(inArray(orgMembers.orgId, orgIds));
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  });

  it('does not seed after a concurrent role change commits Viewer first', async () => {
    const owner = await freshUser();
    const member = await freshUser();
    const [org] = await db
      .insert(organizations)
      .values({
        ownerUserId: owner.id,
        name: 'Sample Viewer barrier',
        slug: `sample-viewer-${randomUUID()}`,
      })
      .returning({ id: organizations.id });
    if (!org) throw new Error('org seed failed');
    transitionOrgIds.push(org.id);
    transitionUserIds.push(owner.id, member.id);
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, member.id));

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready!: (pid: number) => void;
    const acquired = new Promise<number>((resolve) => {
      ready = resolve;
    });
    const demotion = db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, member.id);
      const [session] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(orgMembers)
        .set({ role: 'viewer' })
        .where(
          and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, member.id)),
        );
      ready(session!.pid);
      await released;
    });
    const pid = await acquired;
    const seeding = seed(member.id, { locale: 'en' });
    await waitUntilBlockedBy(pid);
    release();
    await demotion;

    await expect(seeding).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(countSamples(member.id)).resolves.toBe(0);
  });

  it('repairs a Personal sample in the Team created while seeding starts', async () => {
    const user = await freshUser();
    const [legacy] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `transition-sample-${rnd()}`,
        status: 'active',
        addressFull: 'Legacy transition sample',
        isSample: true,
      })
      .returning();
    if (!legacy) throw new Error('transition sample fixture failed');
    await db.insert(videos).values({
      userId: user.id,
      listingId: legacy.id,
      status: 'ready',
      inputType: 'url',
    });
    const transition = await holdTeamTransition(user.id);
    const seeding = seed(user.id, { locale: 'en' });
    try {
      await waitUntilBlockedBy(transition.pid);
    } finally {
      transition.release();
      await transition.done;
    }

    const result = await seeding;
    const [listing] = await db
      .select({ orgId: listings.orgId })
      .from(listings)
      .where(eq(listings.id, result.listingId));
    const [video] = await db
      .select({ orgId: videos.orgId })
      .from(videos)
      .where(eq(videos.listingId, result.listingId));
    expect(listing?.orgId).toBe(transition.orgId);
    expect(video?.orgId).toBe(transition.orgId);
  });

  it('creates exactly one Palermo listing + 5 canonical photos + 1 localized video', async () => {
    const user = await freshUser();

    // A7: the seeder now probes each sample asset's reachability before
    // inserting. Force the probe true so this row-shape assertion still
    // exercises the full insert path (the unreachable branch is covered in
    // src/lib/sample-listing-seeder.test.ts).
    const result = await seed(user.id, { assetExists: async () => true });

    expect(result.created).toBe(true);
    expect(result.listingId).toBeTypeOf('string');

    // Listing row — exactly one, flagged is_sample, status active.
    const listingRows = await db
      .select()
      .from(listings)
      .where(eq(listings.userId, user.id));
    expect(listingRows).toHaveLength(1);
    const [listingRow] = listingRows;
    expect(listingRow?.isSample).toBe(true);
    expect(listingRow?.status).toBe('active');
    expect(listingRow?.slug.startsWith('sample-listing-')).toBe(true);
    expect(listingRow?.addressFull).toBeTruthy();
    expect(listingRow?.priceCents).toBeTypeOf('number');
    expect(listingRow?.operationType).toBe('sale');
    expect(listingRow?.propertyType).toBe('apartment');
    expect(listingRow?.parkingSpots).toBeNull();
    expect(listingRow?.amenities).toEqual([
      'Balcony',
      'Open kitchen',
      'Pet friendly',
    ]);

    expect(listingRow?.market).toBe('AR');
    expect(listingRow?.currency).toBe('ARS');
    expect(listingRow?.addressPublicPart).toContain('Palermo Soho');

    // Five photos pointing at the immutable production bundle, ordered 0..4.
    const photoRows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, result.listingId))
      .orderBy(listingPhotos.orderIndex);
    expect(photoRows).toHaveLength(5);
    expect(photoRows.map((p) => p.r2Key)).toEqual([
      'seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-2.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-3.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-4.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-5.jpg',
    ]);
    expect(photoRows.every((p) => p.isPublic)).toBe(true);

    // One video row, status=ready, pointing at the seed video key.
    const videoRows = await db
      .select()
      .from(videos)
      .where(eq(videos.userId, user.id));
    expect(videoRows).toHaveLength(1);
    expect(videoRows[0]?.status).toBe('ready');
    expect(videoRows[0]?.outputMasterR2Key).toBe(
      'seed/demo/ar/demo-palermo-soho-loft/en.mp4',
    );
    expect(videoRows[0]?.listingId).toBe(result.listingId);
  });

  // --- active-listing cap -------------------------------------------------
  // The sample is written `active`, so it takes one of the workspace's slots
  // like any other listing. It must obey the same cap every other create path
  // obeys — landing as a `draft` when no slot is free, never pushing the
  // workspace over its ceiling. `getEntitlements(null).listingCap` is 25, and
  // a user with no subscription row resolves entitledPlan=null, so 25 filler
  // rows are exactly "full" for these fixtures.
  async function fillActive(
    userId: string,
    orgId: string | null,
    count: number,
  ): Promise<void> {
    await db.insert(listings).values(
      Array.from({ length: count }, () => ({
        userId,
        orgId,
        slug: `filler-${rnd()}`,
        addressFull: 'Filler St',
        status: 'active' as const,
      })),
    );
  }

  it('still creates the sample at a full workspace, but demotes it to draft', async () => {
    const prevCap = process.env.MAX_ACTIVE_LISTINGS;
    process.env.MAX_ACTIVE_LISTINGS = '25';
    try {
      const user = await freshUser();
      await fillActive(user.id, null, 25);

      const result = await seed(user.id, { locale: 'en' });

      // Created — the activation lever survives; the agent keeps their example.
      expect(result.created).toBe(true);
      expect(await countSamples(user.id)).toBe(1);
      const [row] = await db
        .select({ status: listings.status })
        .from(listings)
        .where(eq(listings.id, result.listingId));
      // Demoted — it does not exceed the configured MAX_ACTIVE_LISTINGS soft cap.
      expect(row?.status).toBe('draft');
      // Media is intact, so it publishes the moment a slot frees up.
      const photoRows = await db
        .select({ id: listingPhotos.id })
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, result.listingId));
      expect(photoRows).toHaveLength(5);
      const videoRows = await db
        .select({ id: videos.id })
        .from(videos)
        .where(eq(videos.listingId, result.listingId));
      expect(videoRows).toHaveLength(1);
    } finally {
      if (prevCap === undefined) delete process.env.MAX_ACTIVE_LISTINGS;
      else process.env.MAX_ACTIVE_LISTINGS = prevCap;
    }
  });

  it('leaves the sample active when the last slot is still free', async () => {
    const prevCap = process.env.MAX_ACTIVE_LISTINGS;
    process.env.MAX_ACTIVE_LISTINGS = '25';
    try {
      const user = await freshUser();
      await fillActive(user.id, null, 24);

      const result = await seed(user.id, { locale: 'en' });

      const [row] = await db
        .select({ status: listings.status })
        .from(listings)
        .where(eq(listings.id, result.listingId));
      expect(row?.status).toBe('active');
    } finally {
      if (prevCap === undefined) delete process.env.MAX_ACTIVE_LISTINGS;
      else process.env.MAX_ACTIVE_LISTINGS = prevCap;
    }
  });

  it('counts the whole Team: a member seeding into a full org gets a draft', async () => {
    const prevCap = process.env.MAX_ACTIVE_LISTINGS;
    process.env.MAX_ACTIVE_LISTINGS = '25';
    try {
      const owner = await freshUser();
      const member = await freshUser();
      const [org] = await db
        .insert(organizations)
        .values({
          ownerUserId: owner.id,
          name: 'Sample cap Team',
          slug: `sample-cap-${randomUUID()}`,
        })
        .returning({ id: organizations.id });
      if (!org) throw new Error('org seed failed');
      transitionOrgIds.push(org.id);
      transitionUserIds.push(owner.id, member.id);
      await db.insert(orgMembers).values([
        { orgId: org.id, userId: owner.id, role: 'manager', status: 'active' },
        { orgId: org.id, userId: member.id, role: 'agent', status: 'active' },
      ]);
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(inArray(users.id, [owner.id, member.id]));
      // Every active row belongs to the OWNER: the member has none of their own,
      // so an actor-scoped count would see 0 used and hand out slot 26.
      await fillActive(owner.id, org.id, 25);

      const result = await seed(member.id, { locale: 'en' });

      expect(result.created).toBe(true);
      const [row] = await db
        .select({ status: listings.status, orgId: listings.orgId })
        .from(listings)
        .where(eq(listings.id, result.listingId));
      expect(row?.orgId).toBe(org.id);
      expect(row?.status).toBe('draft');
    } finally {
      if (prevCap === undefined) delete process.env.MAX_ACTIVE_LISTINGS;
      else process.env.MAX_ACTIVE_LISTINGS = prevCap;
    }
  });

  it('does not re-activate a demoted sample when onboarding replays', async () => {
    const prevCap = process.env.MAX_ACTIVE_LISTINGS;
    process.env.MAX_ACTIVE_LISTINGS = '25';
    try {
      const user = await freshUser();
      await fillActive(user.id, null, 25);

      const first = await seed(user.id, { locale: 'en' });
      // The repair path re-asserts the canonical metadata, status: 'active'
      // included — the settlement has to run there too or an at-least-once
      // onboarding submit walks the workspace back over cap.
      const second = await seed(user.id, { locale: 'en' });

      expect(second.created).toBe(false);
      expect(second.listingId).toBe(first.listingId);
      const [row] = await db
        .select({ status: listings.status })
        .from(listings)
        .where(eq(listings.id, first.listingId));
      expect(row?.status).toBe('draft');
    } finally {
      if (prevCap === undefined) delete process.env.MAX_ACTIVE_LISTINGS;
      else process.env.MAX_ACTIVE_LISTINGS = prevCap;
    }
  });

  it('does not depend on private R2 photo probes for the immutable bundle', async () => {
    const user = await freshUser();
    const result = await seed(user.id, { assetExists: async () => false });
    const photoRows = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, result.listingId));
    expect(photoRows).toHaveLength(5);
  });

  it('does not depend on private R2 video probes for the immutable bundle', async () => {
    const user = await freshUser();
    await seed(user.id, { assetExists: async () => false });
    const videoRows = await db
      .select()
      .from(videos)
      .where(eq(videos.userId, user.id));
    expect(videoRows).toHaveLength(1);
  });

  it('is idempotent — second call is a no-op (no new rows)', async () => {
    const user = await freshUser();

    // A7: force the reachability probe true so the photo/video rows are
    // actually inserted (this test asserts they exist + don't duplicate).
    const first = await seed(user.id, { assetExists: async () => true });
    expect(first.created).toBe(true);
    expect(await countSamples(user.id)).toBe(1);

    const second = await seed(user.id, { assetExists: async () => true });
    expect(second.created).toBe(false);
    expect(second.listingId).toBe(first.listingId);

    // No additional listings, photos, or videos.
    expect(await countSamples(user.id)).toBe(1);
    const photoRows = await db
      .select({ id: listingPhotos.id })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, first.listingId));
    expect(photoRows).toHaveLength(5);
    const videoRows = await db
      .select({ id: videos.id })
      .from(videos)
      .where(eq(videos.userId, user.id));
    expect(videoRows).toHaveLength(1);
  });

  it.each([
    {
      legacyMarket: 'BR' as const,
      legacyCurrency: 'BRL',
      locale: 'pt-BR',
      expectedDescription: 'Loft luminoso no coração',
      expectedAmenities: ['Varanda', 'Cozinha integrada', 'Pet friendly'],
      expectedVideo: 'pt.mp4',
    },
    {
      legacyMarket: 'US' as const,
      legacyCurrency: 'USD',
      locale: 'en',
      expectedDescription: 'Bright loft in the heart',
      expectedAmenities: ['Balcony', 'Open kitchen', 'Pet friendly'],
      expectedVideo: 'en.mp4',
    },
  ])(
    'repairs an existing $legacyMarket legacy sample in place without creating a duplicate',
    async ({
      legacyMarket,
      legacyCurrency,
      locale,
      expectedDescription,
      expectedAmenities,
      expectedVideo,
    }) => {
      const user = await freshUser();
      const [legacy] = await db
        .insert(listings)
        .values({
          userId: user.id,
          slug: `legacy-${rnd()}`,
          status: 'active',
          market: legacyMarket,
          addressFull: '123 Legacy Street',
          addressPublicPart: 'Legacy neighborhood',
          neighborhood: 'Legacy neighborhood',
          priceCents: 123_00,
          currency: legacyCurrency,
          beds: 9,
          baths: 8,
          m2: 999,
          parkingSpots: 4,
          amenities: ['Legacy amenity'],
          descriptionLong: 'Legacy sample copy',
          isSample: true,
        })
        .returning();
      if (!legacy) throw new Error('legacy fixture failed');
      await db.insert(listingPhotos).values({
        listingId: legacy.id,
        orderIndex: 0,
        r2Key: 'seed/sample/legacy-photo.jpg',
      });
      await db.insert(videos).values({
        userId: user.id,
        listingId: legacy.id,
        inputType: 'url',
        status: 'ready',
        outputMasterR2Key: 'seed/sample/legacy-video.mp4',
      });

      const result = await seed(user.id, { locale });

      expect(result).toEqual({ listingId: legacy.id, created: false });
      expect(await countSamples(user.id)).toBe(1);
      const [repaired] = await db
        .select()
        .from(listings)
        .where(eq(listings.id, legacy.id));
      expect(repaired).toMatchObject({
        market: 'AR',
        currency: 'ARS',
        priceCents: 24_500_000_00,
        beds: 2,
        baths: 1,
        m2: 68,
        parkingSpots: null,
        neighborhood: 'Palermo Soho',
      });
      expect(repaired?.addressFull).toContain('Palermo Soho');
      expect(repaired?.descriptionLong).toContain(expectedDescription);
      expect(repaired?.amenities).toEqual(expectedAmenities);

      const repairedPhotos = await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, legacy.id))
        .orderBy(listingPhotos.orderIndex);
      expect(repairedPhotos.map((photo) => photo.r2Key)).toEqual([
        'seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
        'seed/demo/ar/demo-palermo-soho-loft/photo-2.jpg',
        'seed/demo/ar/demo-palermo-soho-loft/photo-3.jpg',
        'seed/demo/ar/demo-palermo-soho-loft/photo-4.jpg',
        'seed/demo/ar/demo-palermo-soho-loft/photo-5.jpg',
      ]);
      const repairedVideos = await db
        .select()
        .from(videos)
        .where(eq(videos.listingId, legacy.id));
      expect(repairedVideos).toHaveLength(1);
      expect(
        repairedVideos[0]?.outputMasterR2Key?.endsWith(expectedVideo),
      ).toBe(true);
    },
  );

  it('uses Palermo Soho facts and Spanish copy for an es locale', async () => {
    const user = await freshUser();
    const result = await seed(user.id, {
      assetExists: async () => true,
      locale: 'es-AR',
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, result.listingId));
    expect(row?.currency).toBe('ARS');
    expect(row?.market).toBe('AR');
    expect(row?.m2).toBeTypeOf('number'); // stored area is always m²
    expect(row?.addressFull).toContain('Palermo Soho');
    expect(row?.descriptionLong).toContain('Loft luminoso');
    expect(row?.parkingSpots).toBeNull();
    expect(row?.amenities).toEqual([
      'Balcón',
      'Cocina integrada',
      'Pet friendly',
    ]);
  });

  it('keeps Palermo Soho facts and translates copy for a pt locale', async () => {
    const user = await freshUser();
    const result = await seed(user.id, {
      assetExists: async () => true,
      locale: 'pt-BR',
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, result.listingId));
    expect(row?.currency).toBe('ARS');
    expect(row?.market).toBe('AR');
    expect(row?.addressFull).toContain('Palermo Soho');
    expect(row?.descriptionLong).toContain('Loft luminoso');
    expect(row?.parkingSpots).toBeNull();
    expect(row?.amenities).toEqual([
      'Varanda',
      'Cozinha integrada',
      'Pet friendly',
    ]);
  });

  it('keeps Palermo Soho facts and translates copy for en', async () => {
    const user = await freshUser();
    const result = await seed(user.id, {
      assetExists: async () => true,
      locale: 'en',
    });
    const [row] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, result.listingId));
    expect(row?.currency).toBe('ARS');
    expect(row?.market).toBe('AR');
    expect(row?.descriptionLong).toContain('Bright loft');
    expect(row?.parkingSpots).toBeNull();
    expect(row?.amenities).toEqual(['Balcony', 'Open kitchen', 'Pet friendly']);
  });

  it('defaults to the Palermo Soho English sample when no locale is passed', async () => {
    const user = await freshUser();
    const result = await seed(user.id, { assetExists: async () => true });
    const [row] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, result.listingId));
    expect(row?.currency).toBe('ARS');
    expect(row?.market).toBe('AR');
  });

  it('listPublicListings excludes is_sample=true rows', async () => {
    const user = await freshUser();
    // Need an agent_profile so the inner join in listPublicListings hits.
    const agent = await upsertAgentProfile(user.id, {
      slug: `pub-${rnd()}`.slice(0, 30),
      displayName: 'Sample Tester',
      personalWhatsappE164: '+5491133334444',
      languages: ['en'],
    });

    // Seed the sample first.
    await seed(user.id);

    // Add a real listing (also active) so we know the public query
    // filters specifically on is_sample, not just "any active row".
    await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`.slice(0, 30),
      status: 'active',
      isPublished: true,
      addressFull: '500 Real St',
      addressPublicPart: 'Real Neighborhood',
      isSample: false,
    });

    const publicRows = await listPublicListings(agent.slug);

    // Exactly one row visible publicly — the real listing.
    expect(publicRows).toHaveLength(1);
    expect(publicRows.some((r) => r.slug.startsWith('sample-listing-'))).toBe(
      false,
    );
  });

  it('seedSilent swallows errors and never throws', async () => {
    // Pass a syntactically valid UUID that doesn't exist in users so the
    // FK insert into listings fails. seedSilent must not propagate.
    const bogusUserId = '00000000-0000-0000-0000-000000000000';
    await expect(seedSilent(bogusUserId)).resolves.toBeUndefined();
    expect(await countSamples(bogusUserId)).toBe(0);
  });

  it('a second seed for the same user creates no duplicate and returns the existing id', async () => {
    const userId = (await freshUser()).id;
    const first = await seed(userId, { assetExists: async () => false });
    const second = await seed(userId, { assetExists: async () => false });
    expect(second.created).toBe(false);
    expect(second.listingId).toBe(first.listingId);

    const samples = await db
      .select({ id: listings.id })
      .from(listings)
      .where(and(eq(listings.userId, userId), eq(listings.isSample, true)));
    expect(samples).toHaveLength(1);
  });
});
