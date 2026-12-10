import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, listingPhotos, listings, users, videos } from '@reeltor/db';
import { objectExists, publicDownload } from '@reeltor/storage-notify/r2';

vi.mock('@reeltor/storage-notify/r2', () => ({
  objectExists: vi.fn(async () => true),
  publicDownload: vi.fn(async (key: string) => `/api/dev-asset/${key}`),
}));

import { loadSamplePreview } from './sample-preview';

const userIds: string[] = [];

async function seedUser(): Promise<string> {
  const id = randomUUID();
  userIds.push(id);
  await db.insert(users).values({ id, email: `${id}@sample-preview.test` });
  return id;
}

async function seedSample(userId: string) {
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      slug: `sample-${randomUUID()}`,
      addressFull: 'Av. Cerviño 3475, Palermo, Buenos Aires',
      addressPublicPart: 'Palermo, Buenos Aires',
      neighborhood: 'Palermo',
      priceCents: 350_000_000_00,
      currency: 'ARS',
      isSample: true,
    })
    .returning();
  if (!listing) throw new Error('sample fixture failed');
  return listing;
}

afterEach(async () => {
  for (const userId of userIds.splice(0)) {
    await db.delete(users).where(eq(users.id, userId));
  }
  vi.clearAllMocks();
  vi.mocked(objectExists).mockResolvedValue(true);
});

describe('loadSamplePreview', () => {
  it('returns a serializable display-only projection for the current user sample', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);

    const preview = await loadSamplePreview(userId, 'es-AR');

    expect(preview).toMatchObject({
      id: sample.id,
      slug: sample.slug,
      isSample: true,
      title: 'Propiedad de ejemplo · Palermo Soho',
      address: 'Palermo Soho, CABA',
      priceCents: '2450000000',
      currency: 'ARS',
      detailHref: `/es-AR/app/listings/${sample.id}`,
      videoHref: `/es-AR/app/listings/${sample.id}?tab=video`,
    });
    expect(JSON.parse(JSON.stringify(preview))).toEqual(preview);
    expect(preview).not.toHaveProperty('listingId');
    expect(preview).not.toHaveProperty('action');
  });

  it('uses a tenant-scoped preloaded sample without querying the listing again', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);
    const selectSpy = vi.spyOn(db, 'select');

    await loadSamplePreview(userId, 'en', sample);

    expect(selectSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();
  });

  it('uses five canonical photos and the localized canonical video without private R2 probes', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);
    const preview = await loadSamplePreview(userId, 'pt-BR');

    expect(preview?.photos.map((photo) => photo.url)).toEqual([
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-2.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-3.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-4.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-5.jpg',
    ]);
    expect(preview?.videoUrl).toBe('/api/media/seed/demo/ar/demo-palermo-soho-loft/pt.mp4');
    expect(objectExists).not.toHaveBeenCalled();
    expect(publicDownload).not.toHaveBeenCalled();
  });

  it('replaces stale per-user media with the honest canonical bundle', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);
    await db.insert(listingPhotos).values(
      Array.from({ length: 5 }, (_, orderIndex) => ({
        listingId: sample.id,
        orderIndex,
        r2Key: `seed/sample/stale-photo-${orderIndex + 1}.jpg`,
      })),
    );
    await db.insert(videos).values({
      userId,
      listingId: sample.id,
      inputType: 'url',
      status: 'ready',
      outputMasterR2Key: 'seed/sample/stale-video.mp4',
    });
    vi.mocked(objectExists).mockResolvedValue(false);

    const preview = await loadSamplePreview(userId, 'es-AR');

    expect(preview?.photos).toHaveLength(5);
    expect(preview?.coverUrl).toBe('/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg');
    expect(preview?.videoUrl).toBe('/api/media/seed/demo/ar/demo-palermo-soho-loft/es.mp4');
    expect(objectExists).not.toHaveBeenCalled();
    expect(publicDownload).not.toHaveBeenCalled();
  });

  it('ignores five reachable noncanonical photos instead of presenting a different property', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);
    await db.insert(listingPhotos).values(
      Array.from({ length: 5 }, (_, orderIndex) => ({
        listingId: sample.id,
        orderIndex,
        r2Key: `uploads/reachable-other-property-${orderIndex + 1}.jpg`,
      })),
    );
    vi.mocked(objectExists).mockResolvedValue(true);

    const preview = await loadSamplePreview(userId, 'en');

    expect(preview?.photos.map((photo) => photo.url)).toEqual([
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-2.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-3.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-4.jpg',
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-5.jpg',
    ]);
    expect(objectExists).not.toHaveBeenCalled();
    expect(publicDownload).not.toHaveBeenCalled();
  });

  it('ignores a stale streamable URL and always presents the locale canonical video', async () => {
    const userId = await seedUser();
    const sample = await seedSample(userId);
    await db.insert(videos).values({
      userId,
      listingId: sample.id,
      inputType: 'url',
      status: 'ready',
      outputMasterR2Key: 'seed/sample/stale-video.mp4',
      outputStreamableUrl: 'https://streamable.com/a-different-property',
    });

    const preview = await loadSamplePreview(userId, 'pt-BR');

    expect(preview?.videoUrl).toBe(
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/pt.mp4',
    );
    expect(preview?.videoUrl).not.toContain('streamable.com');
  });

  it('does not return another user sample or a real listing', async () => {
    const currentUserId = await seedUser();
    const otherUserId = await seedUser();
    await seedSample(otherUserId);
    await db.insert(listings).values({
      userId: currentUserId,
      slug: `real-${randomUUID()}`,
      addressFull: 'Real listing',
      isSample: false,
    });

    await expect(loadSamplePreview(currentUserId, 'en')).resolves.toBeNull();
  });
});
