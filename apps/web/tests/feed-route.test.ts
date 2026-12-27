import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentProfile, db, listingPhotos, listings, users } from '@reeltor/db';

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicAssetUrl: (key: string) => `https://cdn.test/${key}`,
  publicDownload: vi.fn(),
  presignDownload: vi.fn(),
}));

import { GET } from '../src/app/feed/[slug]/[file]/route';

const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedPublishedAgent(enabled: boolean) {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  const slug = `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u!.id, slug, displayName: 'Ana Lopez', portalFeedEnabled: enabled,
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u!.id, slug: `unit-${rnd()}`, publicSlug: `pub-${rnd()}`,
      addressFull: 'Secret 1', addressPublicPart: 'Caballito',
      status: 'active', isPublished: true, priceCents: 100_000, currency: 'USD',
    })
    .returning();
  await db.insert(listingPhotos).values({
    listingId: l!.id, r2Key: `photos/${l!.id}.jpg`, orderIndex: 0, isPublic: true,
  });
  return { slug, userId: u!.id };
}

function call(slug: string, file: string) {
  return GET(new Request(`https://reeltor.test/feed/${slug}/${file}`), {
    params: Promise.resolve({ slug, file }),
  });
}

describe('GET /feed/[slug]/[file]', () => {
  let agent: { slug: string; userId: string };
  beforeEach(async () => {
    agent = await seedPublishedAgent(true);
  });

  it('serves the generic JSON feed with a cache header', async () => {
    const res = await call(agent.slug, 'reeltor.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toContain('max-age=300');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const body = await res.json();
    expect(body.listings).toHaveLength(1);
    expect(body.agent.email).toBeNull();
  });

  it('404s when the agent has not opted in', async () => {
    const off = await seedPublishedAgent(false);
    expect((await call(off.slug, 'reeltor.json')).status).toBe(404);
  });

  it('404s an unknown portal and a path traversal attempt', async () => {
    expect((await call(agent.slug, 'nope.json')).status).toBe(404);
    expect((await call(agent.slug, '..%2F..%2Fetc%2Fpasswd.json')).status).toBe(404);
  });

  it('404s when the extension does not match the mapper format', async () => {
    expect((await call(agent.slug, 'reeltor.xml')).status).toBe(404);
  });

  it('records the pull', async () => {
    await call(agent.slug, 'reeltor.json');
    const { listRecentPortalFeedPulls } = await import('@reeltor/db');
    const rows = await listRecentPortalFeedPulls(agent.userId, 5);
    expect(rows[0]).toMatchObject({ portalId: 'reeltor', listingCount: 1 });
  });

  it('redirects a renamed agent to the public host, not the internal one', async () => {
    const { eq } = await import('drizzle-orm');
    const old = `old-${rnd()}`;
    await db
      .update(agentProfile)
      .set({ previousSlugs: [old] })
      .where(eq(agentProfile.userId, agent.userId));
    const res = await GET(new Request(`http://web:3000/feed/${old}/reeltor.json`), {
      params: Promise.resolve({ slug: old, file: 'reeltor.json' }),
    });
    expect(res.status).toBe(308);
    const { env } = await import('../src/env');
    expect(res.headers.get('location')).toBe(
      new URL(`/feed/${agent.slug}/reeltor.json`, env.APP_URL).toString(),
    );
  });
});
