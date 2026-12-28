import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let run: typeof import('../src/photo-location-cleanup.js')['cleanOldPhotoLocations'];

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ cleanOldPhotoLocations: run } = await import('../src/photo-location-cleanup.js'));
});

const forget = () =>
  dbm.db
    .delete(dbm.instanceSettings)
    .where(eq(dbm.instanceSettings.key, 'system.photo_location_cleanup'));
afterEach(forget);

it('checks each older photo once, and again only while storage fails', async () => {
  await forget();
  const [user] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  const slug = randomUUID();
  const [listing] = await dbm.db
    .insert(dbm.listings)
    .values({ userId: user!.id, slug, publicSlug: slug, operationType: 'sale', addressFull: 'Test 1' })
    .returning();
  const r2Key = `users/${user!.id}/${slug}.jpg`;
  await dbm.db.insert(dbm.listingPhotos).values({ listingId: listing!.id, r2Key, orderIndex: 0 });

  const clean = vi.fn(async () => false);
  await run(clean);
  expect(clean).toHaveBeenCalledWith(r2Key);
  clean.mockClear().mockResolvedValue(true);
  await run(clean);
  expect(clean).toHaveBeenCalled();
  clean.mockClear();
  await run(clean);
  expect(clean).not.toHaveBeenCalled();
});
