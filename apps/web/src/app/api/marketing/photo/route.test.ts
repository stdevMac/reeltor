import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import { db, listingPhotos, listings, users } from '@reeltor/db';

const mocks = vi.hoisted(() => {
  class TestUnauthenticatedError extends Error {}
  return {
    UnauthenticatedError: TestUnauthenticatedError,
    currentUserId: 'user-a',
    ensureUser: vi.fn(),
    getObjectBuffer: vi.fn(async () => Buffer.from('image')),
  };
});

vi.mock('@/lib/ensure-user', () => ({
  UnauthenticatedError: mocks.UnauthenticatedError,
  ensureUser: mocks.ensureUser,
}));

vi.mock('@reeltor/storage-notify/r2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/storage-notify/r2')>();
  return {
    ...actual,
    getObjectBuffer: mocks.getObjectBuffer,
  };
});

import { GET } from './route';

const createdUserIds: string[] = [];
const createdListingIds: string[] = [];

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

function requestFor(photoId: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/marketing/photo?photoId=${encodeURIComponent(photoId)}`,
  );
}

async function seedUser() {
  const [user] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!user) throw new Error('user seed failed');
  createdUserIds.push(user.id);
  return user;
}

async function seedListingPhoto(
  userId: string,
  keys: { r2Key: string; touchedUpR2Key?: string | null },
) {
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '123 Test St',
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');
  createdListingIds.push(listing.id);
  const [photo] = await db
    .insert(listingPhotos)
    .values({ listingId: listing.id, ...keys })
    .returning();
  if (!photo) throw new Error('photo seed failed');
  return photo;
}

beforeEach(() => {
  mocks.currentUserId = 'user-a';
  mocks.ensureUser.mockReset();
  mocks.ensureUser.mockImplementation(async () => ({
    id: mocks.currentUserId,
    email: `${mocks.currentUserId}@test.local`,
  }));
  mocks.getObjectBuffer.mockReset();
  mocks.getObjectBuffer.mockResolvedValue(Buffer.from('image'));
});

afterEach(async () => {
  if (createdListingIds.length) {
    await db
      .delete(listingPhotos)
      .where(inArray(listingPhotos.listingId, [...createdListingIds]));
    await db
      .delete(listings)
      .where(inArray(listings.id, [...createdListingIds]));
    createdListingIds.length = 0;
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, [...createdUserIds]));
    createdUserIds.length = 0;
  }
});

describe('/api/marketing/photo', () => {
  it('returns 401 when unauthenticated', async () => {
    mocks.ensureUser.mockRejectedValueOnce(
      new mocks.UnauthenticatedError('login required'),
    );

    const res = await GET(requestFor('00000000-0000-0000-0000-000000000000'));

    expect(res.status).toBe(401);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 404 for a malformed photo id before storage lookup', async () => {
    const res = await GET(requestFor('not-a-uuid'));

    expect(res.status).toBe(404);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns the owned touched-up listing photo', async () => {
    const user = await seedUser();
    const photo = await seedListingPhoto(user.id, {
      r2Key: `uploads/${user.id}/original.jpg`,
      touchedUpR2Key: `uploads/${user.id}/touched.png`,
    });
    mocks.currentUserId = user.id;

    const res = await GET(requestFor(photo.id));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(mocks.getObjectBuffer).toHaveBeenCalledWith(
      `uploads/${user.id}/touched.png`,
    );
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('image');
  });

  it('returns 404 for another user photo without touching storage', async () => {
    const owner = await seedUser();
    const caller = await seedUser();
    const photo = await seedListingPhoto(owner.id, {
      r2Key: `uploads/${owner.id}/photo.jpg`,
    });
    mocks.currentUserId = caller.id;

    const res = await GET(requestFor(photo.id));

    expect(res.status).toBe(404);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });

  it('returns 403 for traversal-shaped stored keys before storage lookup', async () => {
    const user = await seedUser();
    const photo = await seedListingPhoto(user.id, {
      r2Key: `uploads/${user.id}/../../apps/web/.env`,
    });
    mocks.currentUserId = user.id;

    const res = await GET(requestFor(photo.id));

    expect(res.status).toBe(403);
    expect(mocks.getObjectBuffer).not.toHaveBeenCalled();
  });
});
