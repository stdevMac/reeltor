/**
 * Co-located tests for GET /api/public/videos/[slug] — M-4 / Task 2.4.
 *
 * The heavier twin of the public /v page (6 table lookups, R2 presigns,
 * view-count scan) previously had NO rate limit. Per-IP + per-slug ceilings
 * keep anonymous scrapers from hammering agent phone numbers / R2.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  videoEvents,
  videos,
  whatsappSessions,
} from '@reeltor/db';

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(async (key: string) => `https://r2.test/${key}`),
  getObjectBuffer: vi.fn(),
  presignDownload: vi.fn(),
  presignUpload: vi.fn(),
  putObject: vi.fn(),
  putFile: vi.fn(),
  publicAssetUrl: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.44',
}));

import { GET } from './route';
import { checkRateLimit } from '@/lib/rate-limit';

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function clearAll(): Promise<void> {
  await db.delete(matchScores);
  await db.delete(leads);
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(listingPhotos);
  await db.delete(videoEvents);
  await db.delete(videos);
  await db.delete(listings);
  await db.delete(whatsappSessions);
  await db.delete(agentProfile);
  await db.delete(users);
}

async function seedReady(publicSlug: string): Promise<void> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Demo',
    languages: ['es-AR'],
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `s-${rnd()}`,
      publicSlug: `pub-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Private St 1',
      neighborhood: 'Palermo',
      propertyType: 'apartment',
    })
    .returning();
  await db.insert(videos).values({
    userId: u.id,
    listingId: l!.id,
    status: 'ready',
    inputType: 'upload',
    sourcePhotos: ['x'],
    publicSlug,
    outputMasterR2Key: 'out/master.mp4',
  });
}

describe('GET /api/public/videos/[slug] — rate limit (M-4 / Task 2.4)', () => {
  beforeEach(async () => {
    await clearAll();
    vi.mocked(checkRateLimit).mockReset();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfter: 1,
    });
  });

  it('429s when the per-IP ceiling is exhausted', async () => {
    await seedReady('pub-rl-ip');
    vi.mocked(checkRateLimit).mockImplementation(async (key: string) => {
      if (key.includes(':ip:') || key.includes('203.0.113.44')) {
        return { allowed: false, count: 99, retryAfter: 12 };
      }
      return { allowed: true, count: 1, retryAfter: 1 };
    });

    const res = await GET(
      new Request('http://localhost/api/public/videos/pub-rl-ip', {
        headers: { 'x-real-ip': '203.0.113.44' },
      }),
      { params: Promise.resolve({ slug: 'pub-rl-ip' }) },
    );
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('rate_limited');
  });

  it('checks both a per-IP and a per-slug limiter key', async () => {
    await seedReady('pub-rl-keys');
    await GET(new Request('http://localhost/api/public/videos/pub-rl-keys'), {
      params: Promise.resolve({ slug: 'pub-rl-keys' }),
    });

    const keys = vi.mocked(checkRateLimit).mock.calls.map((c) => c[0] as string);
    // IP budget must not depend on the attacker-chosen slug.
    expect(keys.some((k) => k.includes('ip') && !k.includes('pub-rl-keys'))).toBe(
      true,
    );
    // Slug budget keeps a single hot share-link from starving others on the IP.
    expect(keys.some((k) => k.includes('slug') && k.includes('pub-rl-keys'))).toBe(
      true,
    );
  });

  it('still serves a ready video when both budgets allow', async () => {
    await seedReady('pub-rl-ok');
    const res = await GET(new Request('http://localhost/api/public/videos/pub-rl-ok'), {
      params: Promise.resolve({ slug: 'pub-rl-ok' }),
    });
    expect(res.status).toBe(200);
  });

  it('titles the listing in the requested language', async () => {
    await seedReady('pub-locale');
    const title = async (query: string) => {
      const res = await GET(
        new Request(`http://localhost/api/public/videos/pub-locale${query}`),
        { params: Promise.resolve({ slug: 'pub-locale' }) },
      );
      return (await res.json()).listing.address;
    };
    expect(await title('?locale=es-AR')).toBe('Departamento en Palermo');
    expect(await title('')).toBe('Apartment in Palermo');
    expect(await title('?locale=xx')).toBe('Apartment in Palermo');
  });

  it('404s when the listing is active but unpublished', async () => {
    const slug = 'pub-unpublished';
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    await db.insert(agentProfile).values({
      userId: u!.id,
      slug: `agent-${rnd()}`,
      displayName: 'Demo',
      languages: ['es-AR'],
    });
    const [l] = await db
      .insert(listings)
      .values({
        userId: u!.id,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isPublished: false,
        addressFull: 'Private St 1',
      })
      .returning();
    await db.insert(videos).values({
      userId: u!.id,
      listingId: l!.id,
      status: 'ready',
      inputType: 'upload',
      sourcePhotos: ['x'],
      publicSlug: slug,
      outputMasterR2Key: 'out/master.mp4',
    });
    const res = await GET(new Request(`http://localhost/api/public/videos/${slug}`), {
      params: Promise.resolve({ slug }),
    });
    expect(res.status).toBe(404);
  });
});
