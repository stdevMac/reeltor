import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentProfile, db, listings, users } from '@reeltor/db';

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.9',
}));

import { POST } from '@/app/api/mcp/route';
import { checkRateLimit } from '@/lib/rate-limit';
import { loadPublicListingBySlug } from './public-catalog';

async function clear() {
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
}

async function seed(count: number) {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  await db.insert(agentProfile).values({
    userId: u!.id,
    slug: `agent-${Math.random().toString(36).slice(2)}`,
    displayName: 'Ana',
  });
  return db
    .insert(listings)
    .values(
      Array.from({ length: count }, (_, i) => ({
        userId: u!.id,
        slug: `unit-${i}`,
        publicSlug: `pub-${i}`,
        status: 'active' as const,
        isPublished: true,
        addressFull: 'Secret 123',
        updatedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
      })),
    )
    .returning();
}

beforeEach(clear);
afterAll(clear);

describe('loadPublicListingBySlug', () => {
  it('finds a listing older than the newest hundred', async () => {
    const rows = await seed(105);
    const oldest = rows.find((r) => r.slug === 'unit-0')!;
    const baseUrl = 'https://example.test';
    for (const slug of [oldest.id, 'pub-0', 'unit-0']) {
      expect((await loadPublicListingBySlug({ slug, baseUrl }))?.id).toBe(oldest.id);
    }
    expect(await loadPublicListingBySlug({ slug: 'nope', baseUrl })).toBeNull();
  });
});

describe('POST /api/mcp', () => {
  const call = (body: unknown) =>
    POST(new Request('http://x/api/mcp', { method: 'POST', body: JSON.stringify(body) }));

  it('answers no notification, known or not', async () => {
    const res = await call({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('is rate limited per client', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      count: 121,
      retryAfter: 30,
    });
    const res = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
  });
});
