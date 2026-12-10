import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolvePublicCoverKey = vi.hoisted(() => vi.fn<(id: string) => Promise<string | null>>());
const getObjectBuffer = vi.hoisted(() => vi.fn(async () => Buffer.from('jpeg-bytes')));
const renderThumbnail = vi.hoisted(() => vi.fn(async () => Buffer.from('webp-bytes')));
const checkRateLimit = vi.hoisted(() => vi.fn(async () => ({ allowed: true, retryAfter: 0 })));

vi.mock('@/lib/public-cover', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/public-cover')>();
  return { ...actual, resolvePublicCoverKey };
});
vi.mock('@reeltor/storage-notify/r2', () => ({ getObjectBuffer }));
vi.mock('@reeltor/media/thumbnail', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/media/thumbnail')>();
  return { ...actual, renderThumbnail };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit,
  clientIpFromHeaders: () => '203.0.113.9',
}));

import { GET } from './route';
import { coverVersion } from '@/lib/public-cover';

const ID = '0b9f2b7e-3c1a-4d2e-9f00-1234567890ab';
const KEY = 'listings/abc/photo-1.jpg';

function call(path: string) {
  return GET(new Request(`https://example.com${path}`), {
    params: Promise.resolve({ id: path.split('/')[4]! }),
  });
}

describe('GET /api/public/listings/[id]/cover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolvePublicCoverKey.mockResolvedValue(KEY);
    checkRateLimit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  });

  it('404s a non-uuid id before touching the database', async () => {
    const res = await call('/api/public/listings/not-a-uuid/cover?w=480');
    expect(res.status).toBe(404);
    expect(resolvePublicCoverKey).not.toHaveBeenCalled();
  });

  it('rejects widths outside the allowlist', async () => {
    const res = await call(`/api/public/listings/${ID}/cover?w=1234`);
    expect(res.status).toBe(400);
    expect(renderThumbnail).not.toHaveBeenCalled();
  });

  it('404s when the listing has no publicly visible cover', async () => {
    resolvePublicCoverKey.mockResolvedValue(null);
    const res = await call(`/api/public/listings/${ID}/cover?w=480`);
    expect(res.status).toBe(404);
    expect(getObjectBuffer).not.toHaveBeenCalled();
  });

  it('serves a webp with immutable caching when the version tag matches', async () => {
    const res = await call(`/api/public/listings/${ID}/cover?w=960&v=${coverVersion(KEY)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(renderThumbnail).toHaveBeenCalledWith(expect.any(Buffer), 960);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('webp-bytes');
  });

  it('still serves the current cover with a short cache when the version is stale', async () => {
    const res = await call(`/api/public/listings/${ID}/cover?w=480&v=deadbeef00`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).not.toContain('immutable');
  });

  it('429s over the per-IP ceiling', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, retryAfter: 30 });
    const res = await call(`/api/public/listings/${ID}/cover?w=480`);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
  });
});
