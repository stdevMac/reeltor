import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { agentProfile, db, listings, users } from '@reeltor/db';

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.9',
}));

import { POST } from '@/app/api/mcp/route';
import { checkRateLimit } from '@/lib/rate-limit';
import { GET as catalogRoute } from '@/app/api/public/listings/route';
import { GET as jsonFeed } from '@/app/feed.json/route';
import { GET as rssFeed } from '@/app/feed.xml/route';
import { GET as llmsFull } from '@/app/llms-full.txt/route';
import {
  loadPublicAgents,
  loadPublicListingBySlug,
  loadPublicListings,
  renderListingMarkdown,
} from './public-catalog';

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

describe('loadPublicListings', () => {
  const baseUrl = 'https://example.test';

  it('finds and counts matches however far back they are', async () => {
    const [newest] = await seed(1);
    await db.execute(sql`
      INSERT INTO listings (user_id, slug, public_slug, status, is_published, address_full, neighborhood, updated_at)
      SELECT ${newest!.userId}::uuid, 'bulk-' || i, 'bulk-' || i, 'active', true, 'Secret 123',
             CASE WHEN i > 10000 THEN 'Colegiales' ELSE 'Palermo' END,
             timestamptz '2025-01-01' - i * interval '1 minute'
      FROM generate_series(1, 10005) AS i`);
    const { items, total } = await loadPublicListings({
      baseUrl,
      filters: { query: 'colegiales', limit: 2 },
    });
    expect(total).toBe(5);
    expect(items.map((l) => l.slug)).toEqual(['bulk-10001', 'bulk-10002']);
    const all = await loadPublicListings({ baseUrl, filters: { limit: 2 } });
    expect(all.total).toBe(10_006);
    expect(all.items.map((l) => l.slug)).toEqual(['unit-0', 'bulk-1']);
  }, 60_000);

  it('finds an amenity by the stored word and by its name in other languages', async () => {
    const [row] = await seed(1);
    await db
      .update(listings)
      .set({ amenities: ['Alberca', 'Air conditioning', '24h Security'] })
      .where(eq(listings.id, row!.id));
    const count = async (query: string) =>
      (await loadPublicListings({ baseUrl, filters: { query } })).total;
    for (const q of ['alberca', 'pool', 'swimming pool', 'pileta', 'air condi', 'ac', '24h security'])
      expect(await count(q), q).toBe(1);
    expect(await count('gym')).toBe(0);
  });

  it('titles in the requested language, English when none is asked for', async () => {
    const [row] = await seed(1);
    await db
      .update(listings)
      .set({ neighborhood: 'Palermo', propertyType: 'apartment' })
      .where(eq(listings.id, row!.id));
    const title = async (locale?: string) =>
      (await loadPublicListings({ baseUrl, locale })).items[0]!.title;
    expect(await title('es-AR')).toBe('Departamento en Palermo');
    expect(await title('pt-BR')).toBe('Apartamento em Palermo');
    expect(await title()).toBe('Apartment in Palermo');
  });
});

describe('loadPublicAgents', () => {
  it('keeps the agents with most listings when there are more than the limit', async () => {
    await seed(1);
    await db.update(listings).set({ publicSlug: 'other' });
    await seed(3);
    const agents = await loadPublicAgents({ baseUrl: 'https://example.test', limit: 1 });
    expect(agents.map((a) => a.activeListingCount)).toEqual([3]);
  });
});

describe('what the public outputs say about a listing', () => {
  it("never the agent's private title, and areas as people read them", async () => {
    const [row] = await seed(1);
    await db.update(listings).set({
      title: 'Divorce sale, take any offer',
      market: 'AR',
      neighborhood: 'Palermo',
      propertyType: 'house',
      m2: 85.47,
    });
    const slug = row!.publicSlug!;
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const res = await POST(
        new Request('http://x/api/mcp', {
          method: 'POST',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        }),
      );
      return res.text();
    };
    const get = (url: string) => new Request(`http://x${url}`) as never;
    const outputs = await Promise.all([
      mcp('search_listings', {}),
      mcp('get_listing', { slug }),
      catalogRoute(get('/api/public/listings')).then((r) => r.text()),
      jsonFeed().then((r) => r.text()),
      rssFeed().then((r) => r.text()),
      llmsFull(get('/llms-full.txt')).then((r) => r.text()),
      loadPublicListingBySlug({ slug, baseUrl: 'https://example.test' }).then(
        (l) => renderListingMarkdown(l!, 'Realtor'),
      ),
    ]);
    for (const output of outputs) {
      expect(output).toContain('Palermo');
      expect(output).not.toContain('Divorce');
    }
    expect(outputs.at(-1)).toContain('85.5 m²');
  });

  it('gives back the ft² the agent typed', async () => {
    const [row] = await seed(1);
    // 1,050 ft² as stored.
    await db.update(listings).set({ market: 'US', m2: 97.55 });
    const listing = await loadPublicListingBySlug({
      slug: row!.publicSlug!,
      baseUrl: 'https://example.test',
    });
    const rss = await rssFeed().then((r) => r.text());
    const llms = await llmsFull(new Request('http://x/llms-full.txt') as never).then(
      (r) => r.text(),
    );
    for (const output of [renderListingMarkdown(listing!, 'Realtor'), rss, llms]) {
      expect(output).toMatch(/1,050/);
    }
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
