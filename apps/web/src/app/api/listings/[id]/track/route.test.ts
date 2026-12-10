/**
 * M-3 / Task 2.5: client-controlled visitorHashSalt must not poison analytics.
 * A rotating salt made every beacon a new "visitor" → ~86,400 fabricated
 * view/wa_click rows per day per IP on a victim's listing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentProfile,
  db,
  listingEvents,
  listings,
  users,
} from '@reeltor/db';

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.50',
}));

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function clearAll(): Promise<void> {
  await db.delete(listingEvents);
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
}

async function seedAgentAndListing(): Promise<{ listingId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Track Agent',
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `lst-${rnd()}`,
      publicSlug: `pub-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Test St 1',
    })
    .returning();
  if (!l) throw new Error('seed listing failed');
  return { listingId: l.id };
}

describe('POST /api/listings/[id]/track — server-only visitor salt (M-3)', () => {
  let POST: typeof import('./route').POST;

  beforeAll(async () => {
    const mod = await import('./route');
    POST = mod.POST;
  });

  beforeEach(clearAll);
  afterAll(clearAll);

  function makeRequest(body: unknown): Request {
    return new Request('http://test.local/api/listings/x/track', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.50',
        'user-agent': 'test-ua-m3',
        'accept-language': 'en-US,en;q=0.8',
      },
      body: JSON.stringify(body),
    });
  }

  it('ignores a client-supplied visitorHashSalt (same visitorHash for rotating salts)', async () => {
    const { listingId } = await seedAgentAndListing();

    const res1 = await POST(makeRequest({ kind: 'view', visitorHashSalt: 'salt-A' }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res1.status).toBe(204);

    // Second beacon with a DIFFERENT client salt must still dedupe to one row —
    // proving the salt is not mixed into the visitor hash.
    const res2 = await POST(makeRequest({ kind: 'view', visitorHashSalt: 'salt-B' }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res2.status).toBe(204);

    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(1);
  });

  it('does not require visitorHashSalt in the body (server-derived only)', async () => {
    const { listingId } = await seedAgentAndListing();
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(204);
    expect(await db.select().from(listingEvents)).toHaveLength(1);
  });
});
