import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  classificationCapForWorkspace,
  dataCleanupJobs,
  db,
  issueWorkspaceUploadIntent,
  jobOutbox,
  listingPhotos,
  listings,
  reserveClassifications,
  users,
  workspaceUploadIntents,
} from '@reeltor/db';
import { attachCreatedListingPhotos } from './listing-photo-creation';

const stored = vi.hoisted(() => ({ missing: new Set<string>() }));
vi.mock('@reeltor/storage-notify/r2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reeltor/storage-notify/r2')>()),
  // The head call also returns null when storage is only unreachable.
  headObject: async () => null,
  isObjectMissing: async (key: string) => stored.missing.has(key),
}));

async function seedListing() {
  const [user] = await db.insert(users).values({
    email: `creation-photos-${crypto.randomUUID()}@test.local`,
  }).returning();
  if (!user) throw new Error('user seed failed');
  await db.insert(agentProfile).values({
    userId: user.id,
    slug: `creation-photos-${crypto.randomUUID()}`,
    displayName: 'Creation Photos',
  });
  const [listing] = await db.insert(listings).values({
    userId: user.id,
    slug: `creation-${crypto.randomUUID()}`,
    status: 'active',
    addressFull: '123 Durable St',
  }).returning();
  if (!listing) throw new Error('listing seed failed');
  return { user, listing };
}

describe('attachCreatedListingPhotos', () => {
  beforeEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
    await db.delete(jobOutbox);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  afterEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
  });

  it('skips an imported photo whose file was erased with an earlier listing', async () => {
    const { user, listing } = await seedListing();
    stored.missing.add('imports/erased.webp');
    await expect(
      attachCreatedListingPhotos({
        userId: user.id,
        listingId: listing.id,
        imported: [{ r2Key: 'imports/erased.webp' }, { r2Key: 'imports/kept.webp' }],
        uploaded: [],
      }),
    ).resolves.toEqual({ ok: true, attached: 1 });
    const photos = await db.select().from(listingPhotos);
    expect(photos.map((p) => p.r2Key)).toEqual(['imports/kept.webp']);
  });

  it('attaches the photo without a classify job when the monthly AI pool is empty', async () => {
    const { user, listing } = await seedListing();
    await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: classificationCapForWorkspace(),
        cap: classificationCapForWorkspace(),
      }),
    );

    await expect(
      attachCreatedListingPhotos({
        userId: user.id,
        listingId: listing.id,
        imported: [{ r2Key: 'imports/trusted.webp' }],
        uploaded: [],
      }),
    ).resolves.toEqual({ ok: true, attached: 1 });
    expect(await db.select().from(jobOutbox)).toEqual([]);
  });

  it('atomically consumes uploads, inserts photos, and publishes one durable classify job each', async () => {
    const { user, listing } = await seedListing();
    const keys = [
      `uploads/${user.id}/one.jpg`,
      `uploads/${user.id}/two.jpg`,
    ];
    const intents = await Promise.all(keys.map((objectKey) =>
      issueWorkspaceUploadIntent(user.id, {
        purpose: 'generic', objectKey, expectedContentType: 'image/jpeg',
        expectedBytes: 1024, expiresInMs: 600_000,
      }),
    ));

    const result = await attachCreatedListingPhotos({
      userId: user.id,
      listingId: listing.id,
      imported: [{ r2Key: 'imports/trusted.webp' }],
      uploaded: keys.map((r2Key, index) => ({
        r2Key,
        intentToken: intents[index]!.intentToken,
        observedContentType: 'image/jpeg',
        observedBytes: 1024,
      })),
    });

    expect(result).toMatchObject({ ok: true, attached: 3 });
    const photos = await db.select().from(listingPhotos)
      .where(eq(listingPhotos.listingId, listing.id));
    expect(photos).toHaveLength(3);
    const jobs = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.topic, 'classify-photo'));
    expect(jobs).toHaveLength(3);
    expect(new Set(jobs.map((job) => job.dedupeKey)).size).toBe(3);
    expect(jobs.every((job) => job.status === 'pending')).toBe(true);
    expect(
      jobs.every(
        (job) =>
          (job.payload as { classificationGeneration?: number })
            .classificationGeneration === 1,
      ),
    ).toBe(true);
    for (const intent of intents) {
      expect((await db.select().from(workspaceUploadIntents)
        .where(eq(workspaceUploadIntents.id, intent.id)))[0]?.status).toBe('consumed');
      expect(await db.select().from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.id, intent.id))).toEqual([]);
    }
  });
});
