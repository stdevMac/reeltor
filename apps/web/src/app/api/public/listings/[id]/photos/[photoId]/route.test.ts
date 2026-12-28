import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolvePublicPhotoKey = vi.hoisted(() =>
  vi.fn<(id: string, photoId: string) => Promise<string | null>>(),
);
const getObjectBuffer = vi.hoisted(() => vi.fn(async () => Buffer.from('jpeg')));
const renderThumbnail = vi.hoisted(() => vi.fn(async () => Buffer.from('webp')));

vi.mock('@/lib/public-cover', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/public-cover')>();
  return { ...actual, resolvePublicPhotoKey };
});
vi.mock('@reeltor/storage-notify/r2', () => ({ getObjectBuffer }));
vi.mock('@reeltor/media/thumbnail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/media/thumbnail')>();
  return { ...actual, renderThumbnail };
});
const checkRateLimit = vi.hoisted(() =>
  vi.fn(async (_key: string, _limit: number, _windowS: number) => ({
    allowed: true,
    retryAfter: 0,
  })),
);
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit,
  clientIpFromHeaders: () => '203.0.113.9',
}));

import { feedPhotoUrl } from '@/lib/public-cover';
import { GET } from './route';

const LISTING = '0b9f2b7e-3c1a-4d2e-9f00-1234567890ab';
const PHOTO = '7c1d4e2f-0a1b-4c3d-8e9f-abcdefabcdef';

function call(photoId: string, query = 'w=160') {
  return GET(
    new Request(`https://example.com/api/public/listings/${LISTING}/photos/${photoId}?${query}`),
    { params: Promise.resolve({ id: LISTING, photoId }) },
  );
}

describe('GET /api/public/listings/[id]/photos/[photoId]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolvePublicPhotoKey.mockResolvedValue('listings/x/photo.jpg');
  });

  it('accepts row ids and demo catalogue ids, rejects anything else', async () => {
    expect((await call(PHOTO)).status).toBe(200);
    expect((await call('demo-catalogue-demo-palermo-soho-loft-photo-2')).status).toBe(200);
    expect((await call('../../etc/passwd')).status).toBe(404);
    expect(resolvePublicPhotoKey).toHaveBeenCalledTimes(2);
  });

  it('renders the 160px strip size', async () => {
    const res = await call(PHOTO, 'w=160');
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(renderThumbnail).toHaveBeenCalledWith(expect.any(Buffer), 160);
  });

  it('gives portal feed photos their own higher limit, only with a valid signature', async () => {
    const query = feedPhotoUrl(LISTING, PHOTO, 'k').split('?')[1]!;
    await call(PHOTO, query);
    await call(PHOTO, 'w=1600&feed=forged');
    await call('demo-catalogue-x-photo-1', query);
    const [feed, forged, otherPhoto] = checkRateLimit.mock.calls;
    expect(feed![0]).toContain('feed-photo');
    expect(feed![1]).toBeGreaterThan(forged![1] * 10);
    for (const plain of [forged!, otherPhoto!]) {
      expect(plain[0]).not.toContain('feed-photo');
    }
  });

  it('404s when the photo is not public on a public listing', async () => {
    resolvePublicPhotoKey.mockResolvedValue(null);
    expect((await call(PHOTO)).status).toBe(404);
    expect(getObjectBuffer).not.toHaveBeenCalled();
  });
});
