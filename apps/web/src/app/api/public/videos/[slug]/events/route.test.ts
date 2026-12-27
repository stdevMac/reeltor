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
} from '@reeltor/db';

// D-f (L28/L14): the video-events beacon must mirror the GET payload route's
// gates — only record analytics for a `ready` video whose linked listing (if
// any) is publishable and not a sample. Otherwise an attacker / crawler can
// pre-seed view counts for videos that aren't supposed to be publicly live.

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.9',
}));

import { POST } from './route';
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
  await db.delete(agentProfile);
  await db.delete(users);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u.id;
}

async function seedListing(
  userId: string,
  opts: { status?: string; isSample?: boolean; isDemo?: boolean } = {},
): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `lst-${rnd()}`,
      status: (opts.status ?? 'active') as 'active' | 'draft',
      isPublished: opts.status === 'draft' ? false : true,
      isSample: opts.isSample ?? false,
      isDemo: opts.isDemo ?? false,
      addressFull: 'Test St 1',
    })
    .returning();
  if (!l) throw new Error('seed listing failed');
  return l.id;
}

async function seedVideo(opts: {
  userId: string;
  listingId: string | null;
  status?: 'ready' | 'queued' | 'failed';
  publicSlug: string;
}): Promise<void> {
  await db.insert(videos).values({
    userId: opts.userId,
    listingId: opts.listingId,
    status: opts.status ?? 'ready',
    inputType: 'upload',
    sourcePhotos: ['x'],
    publicSlug: opts.publicSlug,
    outputMasterR2Key: 'out/master.mp4',
  });
}

function makeReq(slug: string): Request {
  return new Request(`http://localhost/api/public/videos/${slug}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'page_view' }),
  });
}

describe('POST /api/public/videos/[slug]/events — publishability gate (D-f)', () => {
  beforeEach(clearAll);

  it('records an event for a ready video with an active, non-sample listing', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-ok' });

    const res = await POST(makeReq('ev-ok'), {
      params: Promise.resolve({ slug: 'ev-ok' }),
    });
    expect(res.status).toBe(200);
    expect(await db.select().from(videoEvents)).toHaveLength(1);
  });

  it('404s and records nothing for a non-ready (queued) video', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, status: 'queued', publicSlug: 'ev-queued' });

    const res = await POST(makeReq('ev-queued'), {
      params: Promise.resolve({ slug: 'ev-queued' }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(videoEvents)).toHaveLength(0);
  });

  it('404s and records nothing when the linked listing is a draft', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId, { status: 'draft' });
    await seedVideo({ userId, listingId, publicSlug: 'ev-draft' });

    const res = await POST(makeReq('ev-draft'), {
      params: Promise.resolve({ slug: 'ev-draft' }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(videoEvents)).toHaveLength(0);
  });

  it('404s and records nothing when the linked listing is a sample', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId, { isSample: true });
    await seedVideo({ userId, listingId, publicSlug: 'ev-sample' });

    const res = await POST(makeReq('ev-sample'), {
      params: Promise.resolve({ slug: 'ev-sample' }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(videoEvents)).toHaveLength(0);
  });

  it('404s and records nothing when the linked listing is a demo listing', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId, { isDemo: true });
    await seedVideo({ userId, listingId, publicSlug: 'ev-demo' });

    const res = await POST(makeReq('ev-demo'), {
      params: Promise.resolve({ slug: 'ev-demo' }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(videoEvents)).toHaveLength(0);
  });

  it('does not record an event for a ready video with no linked listing', async () => {
    const userId = await seedUser();
    await seedVideo({ userId, listingId: null, publicSlug: 'ev-orphan' });

    const res = await POST(makeReq('ev-orphan'), {
      params: Promise.resolve({ slug: 'ev-orphan' }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(videoEvents)).toHaveLength(0);
  });
});

// L13: dedup page_view per visitor (hashed IP+UA+slug short-TTL key) so a single
// visitor reloading the page in quick succession can't inflate the view count,
// and bound the stored Referer/User-Agent to ≤512 chars (the columns are
// unbounded text and the headers are attacker-controlled).
describe('POST /api/public/videos/[slug]/events — dedup + bounded headers (L13)', () => {
  beforeEach(async () => {
    await clearAll();
    // Default: every checkRateLimit call (both the IP gate and the dedup gate)
    // allows the request.
    vi.mocked(checkRateLimit).mockReset();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfter: 1,
    });
  });

  function makePageViewReq(
    slug: string,
    headers: Record<string, string> = {},
  ): Request {
    return new Request(`http://localhost/api/public/videos/${slug}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ event: 'page_view' }),
    });
  }

  it('dedups two page_views from the same visitor within the window (one row)', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-dedup' });

    // First request: both the IP gate and the dedup gate allow it.
    const res1 = await POST(makePageViewReq('ev-dedup'), {
      params: Promise.resolve({ slug: 'ev-dedup' }),
    });
    expect(res1.status).toBe(200);

    // Second request from the same visitor: the IP gate still allows, but the
    // per-visitor dedup gate (limit 1) reports the key already seen → suppress.
    vi.mocked(checkRateLimit).mockImplementation(async (key: string) => {
      if (key.startsWith('video-pageview-dedup:')) {
        return { allowed: false, count: 2, retryAfter: 1 };
      }
      return { allowed: true, count: 1, retryAfter: 1 };
    });
    const res2 = await POST(makePageViewReq('ev-dedup'), {
      params: Promise.resolve({ slug: 'ev-dedup' }),
    });
    expect(res2.status).toBe(200);

    // Only ONE row was inserted despite two requests.
    const rows = await db.select().from(videoEvents);
    expect(rows).toHaveLength(1);
  });

  it('truncates a multi-KB referer/user-agent to ≤512 chars before insert', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-bound' });

    const hugeReferer = 'https://evil.example/' + 'a'.repeat(4000);
    const hugeUa = 'Mozilla/5.0 ' + 'b'.repeat(4000);

    const res = await POST(
      makePageViewReq('ev-bound', { referer: hugeReferer, 'user-agent': hugeUa }),
      { params: Promise.resolve({ slug: 'ev-bound' }) },
    );
    expect(res.status).toBe(200);

    const rows = await db.select().from(videoEvents);
    expect(rows).toHaveLength(1);
    expect((rows[0]!.referrer ?? '').length).toBeLessThanOrEqual(512);
    expect((rows[0]!.userAgent ?? '').length).toBeLessThanOrEqual(512);
  });
});

// M-4 / Task 2.4: the events limiter was keyed video-events:${ip}:${slug}, so an
// attacker who rotates the attacker-chosen slug gets a fresh budget each time.
// An IP-global ceiling must fire regardless of slug, and must be checked first.
describe('POST /api/public/videos/[slug]/events — IP-global rate ceiling (M-4)', () => {
  beforeEach(async () => {
    await clearAll();
    vi.mocked(checkRateLimit).mockReset();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfter: 1,
    });
  });

  it('429s when the IP-global ceiling is exhausted even if the per-slug key is free', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-ip-cap' });

    vi.mocked(checkRateLimit).mockImplementation(async (key: string) => {
      // IP-global key must NOT embed the attacker-chosen slug.
      if (key.startsWith('video-events:') && !key.includes(':ev-ip-cap')) {
        return { allowed: false, count: 99, retryAfter: 7 };
      }
      return { allowed: true, count: 1, retryAfter: 1 };
    });

    const res = await POST(makeReq('ev-ip-cap'), {
      params: Promise.resolve({ slug: 'ev-ip-cap' }),
    });
    expect(res.status).toBe(429);
    expect(await db.select().from(videoEvents)).toHaveLength(0);

    // Prove the IP-global check was actually invoked with a slug-free key.
    const ipKeys = vi
      .mocked(checkRateLimit)
      .mock.calls.map((c) => c[0] as string)
      .filter((k) => k.startsWith('video-events:'));
    expect(ipKeys.some((k) => !k.includes('ev-ip-cap'))).toBe(true);
  });

  it('checks an IP-global key that does not embed the request slug', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-key-shape' });

    await POST(makeReq('ev-key-shape'), {
      params: Promise.resolve({ slug: 'ev-key-shape' }),
    });

    const keys = vi.mocked(checkRateLimit).mock.calls.map((c) => c[0] as string);
    // At least one limiter key for the IP budget must not contain the slug —
    // rotating slugs must not mint a fresh budget.
    const budgetKeys = keys.filter(
      (k) => k.startsWith('video-events') && !k.startsWith('video-pageview-dedup:'),
    );
    expect(budgetKeys.some((k) => !k.includes('ev-key-shape'))).toBe(true);
  });

  it('answers 400, not 500, to a JSON null body', async () => {
    const userId = await seedUser();
    const listingId = await seedListing(userId);
    await seedVideo({ userId, listingId, publicSlug: 'ev-null' });
    const res = await POST(
      new Request('http://x', { method: 'POST', body: 'null' }),
      { params: Promise.resolve({ slug: 'ev-null' }) },
    );
    expect(res.status).toBe(400);
  });
});
