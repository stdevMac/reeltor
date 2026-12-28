import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  dataCleanupJobs,
  db,
  listingPhotos,
  listings,
  marketingPostAssets,
  marketingPosts,
  organizations,
  orgMembers,
  users,
  videos,
} from '@reeltor/db';
import {
  R2_DELETE_BATCH_SIZE,
  buildR2DeleteJobs,
  collectListingMediaKeys,
  enqueueMediaKeyCleanup,
  isAllowedMediaKey,
  sanitizeMediaKeys,
} from './media-cleanup';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@media-cleanup.test` })
    .returning();
  if (!u) throw new Error('user seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Media Cleanup',
  });
  return u.id;
}

async function seedListing(userId: string): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '1 Media St',
    })
    .returning();
  if (!l) throw new Error('listing seed failed');
  return l.id;
}

beforeEach(async () => {
  await db.delete(dataCleanupJobs);
  await db.delete(marketingPostAssets);
  await db.delete(marketingPosts);
  await db.delete(listingPhotos);
  await db.delete(videos);
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
});

describe('isAllowedMediaKey / sanitizeMediaKeys', () => {
  const me = 'user-aaa';
  const other = 'user-bbb';

  it('accepts user namespace + uploads + known legacy prefixes', () => {
    expect(isAllowedMediaKey([me], `uploads/${me}/uuid-photo.jpg`)).toBe(true);
    expect(isAllowedMediaKey([me], `uploads/${me}/imports/i/0-ab.jpg`)).toBe(true);
    expect(
      isAllowedMediaKey([me], `users/${me}/listings/l/photos/p.touchup.jpg`),
    ).toBe(true);
    expect(isAllowedMediaKey([me], `users/${me}/marketing/p/1x1.png`)).toBe(true);
    expect(isAllowedMediaKey([me], 'photos/legacy.jpg')).toBe(true);
    expect(isAllowedMediaKey([me], 'videos/vid/master.mp4')).toBe(true);
    expect(isAllowedMediaKey([me], 'marketing/hero.png')).toBe(true);
  });

  it('rejects foreign tenant namespaces and traversal', () => {
    expect(isAllowedMediaKey([me], `uploads/${other}/x.jpg`)).toBe(false);
    expect(isAllowedMediaKey([me], `users/${other}/marketing/x.png`)).toBe(false);
    expect(isAllowedMediaKey([me], `uploads/${me}/../../etc/passwd`)).toBe(false);
    expect(isAllowedMediaKey([me], `users/${me}/..\\secret`)).toBe(false);
    expect(isAllowedMediaKey([me], '')).toBe(false);
  });

  it('deduplicates and drops null/empty/foreign keys', () => {
    const keys = sanitizeMediaKeys([me], [
      `uploads/${me}/a.jpg`,
      `uploads/${me}/a.jpg`,
      null,
      '',
      `uploads/${other}/steal.jpg`,
      'photos/b.jpg',
      undefined,
    ]);
    expect(keys.sort()).toEqual([`uploads/${me}/a.jpg`, 'photos/b.jpg'].sort());
  });
});

describe('buildR2DeleteJobs', () => {
  it('returns no jobs for an empty key list', () => {
    expect(buildR2DeleteJobs('u1', [])).toEqual([]);
  });

  it('batches keys into payloads of at most R2_DELETE_BATCH_SIZE', () => {
    const keys = Array.from(
      { length: R2_DELETE_BATCH_SIZE + 3 },
      (_, i) => `photos/k-${i}.jpg`,
    );
    const jobs = buildR2DeleteJobs('u1', keys);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]?.kind).toBe('r2_delete');
    expect(jobs[0]?.userIdSnapshot).toBe('u1');
    expect((jobs[0]?.payload.keys as string[]).length).toBe(R2_DELETE_BATCH_SIZE);
    expect((jobs[1]?.payload.keys as string[]).length).toBe(3);
  });
});

describe('collectListingMediaKeys', () => {
  it('collects original/touched-up photos, video outputs/source photos, and listing marketing assets', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    const otherListingId = await seedListing(userId);

    await db.insert(listingPhotos).values([
      {
        listingId,
        r2Key: `uploads/${userId}/living.jpg`,
        touchedUpR2Key: `users/${userId}/listings/${listingId}/photos/p1.touchup.jpg`,
      },
      {
        listingId,
        r2Key: 'photos/legacy-kitchen.jpg',
        touchedUpR2Key: null,
      },
      // Other listing — must not appear.
      {
        listingId: otherListingId,
        r2Key: `uploads/${userId}/other-listing.jpg`,
      },
    ]);

    const videoId = randomUUID();
    await db.insert(videos).values({
      id: videoId,
      userId,
      listingId,
      inputType: 'upload',
      status: 'ready',
      sourcePhotos: [
        `uploads/${userId}/living.jpg`,
        `uploads/${userId}/source-extra.jpg`,
      ],
      outputMasterR2Key: `videos/${videoId}/master.mp4`,
      outputPortraitR2Key: `videos/${videoId}/portrait.mp4`,
      r2Key9x16: `videos/${videoId}/9x16.mp4`,
      r2Key1x1: `videos/${videoId}/1x1.mp4`,
      r2KeyWhatsapp: `videos/${videoId}/whatsapp.mp4`,
      r2Key16x9Unbranded: `videos/${videoId}/unbranded.mp4`,
    });
    // Video on other listing — must not appear.
    await db.insert(videos).values({
      userId,
      listingId: otherListingId,
      inputType: 'upload',
      status: 'ready',
      outputMasterR2Key: 'videos/other/master.mp4',
    });

    const postId = randomUUID();
    await db.insert(marketingPosts).values({
      id: postId,
      userId,
      listingId,
      template: 'just_listed',
      status: 'ready',
      heroPhotoR2Key: `uploads/${userId}/living.jpg`,
      r2Key1x1: `users/${userId}/marketing/${postId}/just_listed.1x1.png`,
      r2Key9x16: `users/${userId}/marketing/${postId}/just_listed.9x16.png`,
    });
    await db.insert(marketingPostAssets).values({
      postId,
      aspect: '1x1',
      r2Key: `users/${userId}/marketing/${postId}/asset.1x1.png`,
      width: 1080,
      height: 1080,
    });
    // Marketing for other listing — must not appear.
    const otherPostId = randomUUID();
    await db.insert(marketingPosts).values({
      id: otherPostId,
      userId,
      listingId: otherListingId,
      template: 'just_listed',
      status: 'ready',
      r2Key1x1: `users/${userId}/marketing/${otherPostId}/other.1x1.png`,
    });

    const keys = await collectListingMediaKeys(userId, listingId);
    expect(keys.sort()).toEqual(
      [
        `uploads/${userId}/living.jpg`,
        `users/${userId}/listings/${listingId}/photos/p1.touchup.jpg`,
        'photos/legacy-kitchen.jpg',
        `uploads/${userId}/source-extra.jpg`,
        `videos/${videoId}/master.mp4`,
        `videos/${videoId}/portrait.mp4`,
        `videos/${videoId}/9x16.mp4`,
        `videos/${videoId}/1x1.mp4`,
        `videos/${videoId}/whatsapp.mp4`,
        `videos/${videoId}/unbranded.mp4`,
        `users/${userId}/marketing/${postId}/just_listed.1x1.png`,
        `users/${userId}/marketing/${postId}/just_listed.9x16.png`,
        `users/${userId}/marketing/${postId}/asset.1x1.png`,
      ].sort(),
    );
    expect(keys).not.toContain(`uploads/${userId}/other-listing.jpg`);
    expect(keys).not.toContain('videos/other/master.mp4');
    expect(keys).not.toContain(
      `users/${userId}/marketing/${otherPostId}/other.1x1.png`,
    );
  });

  it('keeps the keys a former teammate uploaded before the listing was reassigned', async () => {
    const manager = await seedUser();
    const previousAgent = await seedUser();
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Team', slug: `team-${rnd()}`, ownerUserId: manager })
      .returning();
    await db.insert(orgMembers).values([
      { orgId: org!.id, userId: manager, role: 'manager', status: 'active' },
      { orgId: org!.id, userId: previousAgent, role: 'agent', status: 'removed' },
    ]);
    await db.update(users).set({ activeOrgId: org!.id }).where(eq(users.id, manager));
    const listingId = await seedListing(manager);
    await db.insert(listingPhotos).values([
      { listingId, r2Key: `uploads/${previousAgent}/front.jpg` },
      { listingId, r2Key: 'uploads/foreign-user/steal.jpg' },
    ]);

    const keys = await collectListingMediaKeys(manager, listingId);
    expect(keys).toEqual([`uploads/${previousAgent}/front.jpg`]);
    await db.transaction((tx) => enqueueMediaKeyCleanup(tx, manager, keys));
    const [job] = await db.select().from(dataCleanupJobs);
    expect(job?.payload).toEqual({ keys });

    await db.update(users).set({ activeOrgId: null });
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(orgMembers).where(eq(orgMembers.orgId, org!.id));
    await db.delete(organizations).where(eq(organizations.id, org!.id));
  });

  it('collects the keys of a teammate who deleted their account, not of a living stranger', async () => {
    const owner = await seedUser();
    const deleted = await seedUser();
    const stranger = await seedUser();
    const listingId = await seedListing(owner);
    await db.insert(listingPhotos).values([
      {
        listingId,
        r2Key: `uploads/${deleted}/front.jpg`,
        touchedUpR2Key: `users/${deleted}/front.touchup.jpg`,
      },
      { listingId, r2Key: `uploads/${stranger}/theirs.jpg` },
    ]);
    await db.delete(users).where(eq(users.id, deleted));

    const keys = await collectListingMediaKeys(owner, listingId);
    expect([...keys].sort()).toEqual([
      `uploads/${deleted}/front.jpg`,
      `users/${deleted}/front.touchup.jpg`,
    ]);
    await db.transaction((tx) =>
      enqueueMediaKeyCleanup(tx, owner, [...keys, `uploads/${stranger}/theirs.jpg`]),
    );
    const [job] = await db.select().from(dataCleanupJobs);
    expect(job?.payload).toEqual({ keys });
  });

  it('drops foreign-namespace keys poisoned onto owned rows', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await db.insert(listingPhotos).values({
      listingId,
      r2Key: 'uploads/foreign-user/steal.jpg',
      touchedUpR2Key: `uploads/${userId}/ok.jpg`,
    });
    const keys = await collectListingMediaKeys(userId, listingId);
    expect(keys).toEqual([`uploads/${userId}/ok.jpg`]);
  });
});

describe('enqueueMediaKeyCleanup (atomic with caller tx)', () => {
  it('enqueues r2_delete jobs on the same transaction as a row delete', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({
        listingId,
        r2Key: `uploads/${userId}/to-purge.jpg`,
        touchedUpR2Key: `users/${userId}/listings/${listingId}/photos/x.touchup.jpg`,
      })
      .returning();
    if (!photo) throw new Error('photo seed failed');

    const keys = [photo.r2Key, photo.touchedUpR2Key!];
    await db.transaction(async (tx) => {
      await tx.delete(listingPhotos).where(eq(listingPhotos.id, photo.id));
      await enqueueMediaKeyCleanup(tx, userId, keys);
    });

    const remaining = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(remaining).toHaveLength(0);

    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.kind).toBe('r2_delete');
    expect(jobs[0]?.status).toBe('pending');
    expect((jobs[0]?.payload as { keys: string[] }).keys.sort()).toEqual(
      keys.sort(),
    );
  });

  it('rolls back the row delete when enqueue fails', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    const [photo] = await db
      .insert(listingPhotos)
      .values({ listingId, r2Key: `uploads/${userId}/keep.jpg` })
      .returning();
    if (!photo) throw new Error('photo seed failed');

    // Force enqueue failure by using a transaction that deletes, then throws
    // after a successful enqueue would have run — simulate by throwing before
    // commit after a deliberate failure path: invalid via aborted tx.
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(listingPhotos).where(eq(listingPhotos.id, photo.id));
        await enqueueMediaKeyCleanup(tx, userId, [
          `uploads/${userId}/keep.jpg`,
        ]);
        throw new Error('simulated enqueue transport failure');
      }),
    ).rejects.toThrow('simulated enqueue transport failure');

    const remaining = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, photo.id));
    expect(remaining).toHaveLength(1);

    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, userId));
    expect(jobs).toHaveLength(0);
  });
});
