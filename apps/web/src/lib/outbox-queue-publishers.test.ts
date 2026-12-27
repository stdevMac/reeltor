import { afterEach, describe, expect, it, vi } from 'vitest';

const addMedia = vi.fn(async () => ({}));
const addImports = vi.fn(async () => ({}));
const addNotifications = vi.fn(async () => ({}));

vi.mock('ioredis', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
    on: vi.fn(),
    quit: vi.fn(),
    disconnect: vi.fn(),
  };
  }),
}));

vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function (name: string) {
    if (name === 'media') return { add: addMedia, name };
    if (name === 'imports') return { add: addImports, name };
    if (name === 'notifications') return { add: addNotifications, name };
    return { add: vi.fn(), name };
  }),
}));

vi.mock('@/env', () => ({
  env: { REDIS_URL: 'redis://localhost:6379' },
}));

describe('outbox-stable BullMQ jobIds (3-queue consolidated)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    const g = globalThis as typeof globalThis & {
      __reeltorQueueRedis__?: unknown;
      __reeltorMediaQueue__?: unknown;
      __reeltorImportsQueue__?: unknown;
      __reeltorNotificationsQueue__?: unknown;
    };
    delete g.__reeltorQueueRedis__;
    delete g.__reeltorMediaQueue__;
    delete g.__reeltorImportsQueue__;
    delete g.__reeltorNotificationsQueue__;
    vi.resetModules();
  });

  it('enqueueScrapeListing routes onto imports queue with job.name=import.scrape-url', async () => {
    const { enqueueScrapeListing, scrapeListingJobId } =
      await import('./scrape-listing-queue');
    expect(scrapeListingJobId('imp-1')).toBe('scrape-listing_imp-1');
    await enqueueScrapeListing(
      'imp-1',
      'user-1',
      'org-1',
      'https://www.zonaprop.com.ar/x',
    );
    expect(addImports).toHaveBeenCalledWith(
      'import.scrape-url',
      {
        importId: 'imp-1',
        userId: 'user-1',
        orgId: 'org-1',
        url: 'https://www.zonaprop.com.ar/x',
      },
      expect.objectContaining({ jobId: 'scrape-listing_imp-1' }),
    );
  });

  it('enqueueImportPhotos routes onto imports queue with job.name=import.download-photos', async () => {
    const { enqueueImportPhotos, importPhotosJobId } =
      await import('./import-photos-queue');
    expect(importPhotosJobId('imp-2')).toBe('import-photos_imp-2');
    await enqueueImportPhotos('imp-2', 'user-2', 'org-2');
    expect(addImports).toHaveBeenCalledWith(
      'import.download-photos',
      { importId: 'imp-2', userId: 'user-2', orgId: 'org-2' },
      expect.objectContaining({ jobId: 'import-photos_imp-2' }),
    );
  });

  it('enqueueClassifyPhoto routes onto media queue with job.name=photo.classify', async () => {
    const { enqueueClassifyPhoto, classifyPhotoJobId } =
      await import('./classify-photo-queue');
    expect(classifyPhotoJobId('ph-3')).toBe('classify-photo_ph-3');
    await enqueueClassifyPhoto({
      photoId: 'ph-3',
      userId: 'user-3',
      orgId: null,
      listingId: 'list-3',
      classificationGeneration: 1,
    });
    expect(addMedia).toHaveBeenCalledWith(
      'photo.classify',
      {
        photoId: 'ph-3',
        userId: 'user-3',
        orgId: null,
        listingId: 'list-3',
        classificationGeneration: 1,
      },
      expect.objectContaining({ jobId: 'classify-photo_ph-3', attempts: 8 }),
    );

    expect(classifyPhotoJobId('ph-3', 2)).toBe('classify-photo_ph-3_g2');
    await enqueueClassifyPhoto({
      photoId: 'ph-4',
      userId: 'user-3',
      orgId: null,
      listingId: 'list-3',
      classificationGeneration: 4,
    });
    expect(addMedia).toHaveBeenLastCalledWith(
      'photo.classify',
      expect.objectContaining({
        photoId: 'ph-4',
        classificationGeneration: 4,
      }),
      expect.objectContaining({ jobId: 'classify-photo_ph-4_g4', attempts: 8 }),
    );
  });

  it('allows an explicit jobId override (outbox publisher passes dedupeKey)', async () => {
    const { enqueueScrapeListing } = await import('./scrape-listing-queue');
    await enqueueScrapeListing(
      'imp-4',
      'user-4',
      null,
      'https://www.bayut.com/x',
      { jobId: 'scrape-listing_imp-4' },
    );
    expect(addImports).toHaveBeenCalledWith(
      'import.scrape-url',
      expect.any(Object),
      expect.objectContaining({ jobId: 'scrape-listing_imp-4' }),
    );
  });
});
