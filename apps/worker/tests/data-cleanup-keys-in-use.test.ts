import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let findListingPhotoKeysInUse: typeof import('../src/data-cleanup-sweep.js')['findListingPhotoKeysInUse'];
let sweep: typeof import('../src/data-cleanup-sweep.js');
let userId: string;

beforeAll(async () => {
  vi.resetModules();
  dbm = await import('@reeltor/db');
  sweep = await import('../src/data-cleanup-sweep.js');
  ({ findListingPhotoKeysInUse } = sweep);
});

afterAll(async () => {
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

it('finds originals and touched-up copies that a listing still shows', async () => {
  const { db, users, listings, listingPhotos } = dbm;
  const [user] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@keys.test` })
    .returning();
  userId = user!.id;
  const [listing] = await db
    .insert(listings)
    .values({ userId, slug: randomUUID(), status: 'active', addressFull: 'Honduras 4800' })
    .returning();
  await db.insert(listingPhotos).values({
    listingId: listing!.id,
    r2Key: `uploads/${userId}/a.jpg`,
    touchedUpR2Key: `users/${userId}/a.touchup.jpg`,
  });

  const inUse = await findListingPhotoKeysInUse([
    `uploads/${userId}/a.jpg`,
    `users/${userId}/a.touchup.jpg`,
    // More keys than a query can have parameters, as for a very large account.
    ...Array.from({ length: 70_000 }, (_, i) => `uploads/${userId}/gone-${i}.jpg`),
  ]);
  expect([...inUse].sort()).toEqual([
    `uploads/${userId}/a.jpg`,
    `users/${userId}/a.touchup.jpg`,
  ]);
});

it('finds the photos a queued or running render reads, and can postpone them', async () => {
  const { db, videos, dataCleanupJobs } = dbm;
  const key = (name: string) => `uploads/${userId}/${name}.jpg`;
  await db.insert(videos).values([
    { userId, inputType: 'upload', status: 'queued', sourcePhotos: [key('queued')] },
    { userId, inputType: 'upload', status: 'processing', sourcePhotos: [key('running')] },
    { userId, inputType: 'upload', status: 'ready', sourcePhotos: [key('done')] },
  ]);
  const rendering = await sweep.findRenderingKeys([key('queued'), key('running'), key('done')]);
  expect([...rendering].sort()).toEqual([key('queued'), key('running')]);

  const until = new Date('2030-01-01T00:00:00.000Z');
  await sweep.defaultDataCleanupSweepDeps.postponeKeys(userId, [...rendering], until);
  const jobs = await db
    .delete(dataCleanupJobs)
    .where(eq(dataCleanupJobs.userIdSnapshot, userId))
    .returning();
  expect(jobs).toMatchObject([{ kind: 'r2_delete', status: 'pending', availableAt: until }]);
});
