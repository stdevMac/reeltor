/**
 * Track 11: per-listing analytics — coverage.
 *
 * Verifies:
 *   - visitor_hash dedupe window: two 'view' events from the same hash in
 *     under an hour collapse to a single row; the wa_click / contact_open
 *     kinds do NOT dedupe (every CTA tap matters).
 *   - the API endpoint rejects invalid kinds with 400 / bad_kind.
 *   - getListingAnalytics aggregates a seeded dataset correctly: counts
 *     by kind across the last 30d and a per-day sparkline that fills in
 *     zeroes for days with no activity.
 *
 * Uses real local Postgres. Mocks rate-limit to "allow" so we can fire
 * the in-process API handler N times in a row without hitting Redis.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor';
process.env.REDIS_URL ??= 'redis://localhost:6379';

// Mock rate-limit BEFORE importing route handlers that read it.
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    count: 1,
    retryAfter: 1,
  })),
  clientIpFromHeaders: (h: Headers) => h.get('x-forwarded-for') ?? '203.0.113.1',
}));

import {
  agentProfile,
  conversations,
  db,
  leads,
  listingEvents,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  type User,
} from '@reeltor/db';
import {
  computeVisitorHash,
  getListingAnalytics,
  recordListingEvent,
  VIEW_DEDUPE_WINDOW_MS,
} from '../src/lib/listing-events';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgentAndListing(): Promise<{
  user: User;
  listingId: string;
}> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed user failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Test Agent',
    personalWhatsappE164: '+5491155555555',
  });
  const [l] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `lst-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Av. Santa Fe 1234, Recoleta, CABA',
      addressPublicPart: 'Recoleta',
      priceCents: 28_000_000,
      currency: 'USD',
    })
    .returning();
  if (!l) throw new Error('seed listing failed');
  return { user: u, listingId: l.id };
}

async function clearAll(): Promise<void> {
  await db.delete(listingEvents);
  await db.delete(matchScores);
  await db.delete(messages);
  await db.delete(leads);
  await db.delete(conversations);
  await db.delete(listingPhotos);
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
}

describe('computeVisitorHash', () => {
  it('is stable for identical inputs and unique across distinct ones', () => {
    const a1 = computeVisitorHash({
      ip: '203.0.113.1',
      userAgent: 'UA-1',
      listingId: 'lid-1',
    });
    const a2 = computeVisitorHash({
      ip: '203.0.113.1',
      userAgent: 'UA-1',
      listingId: 'lid-1',
    });
    const b = computeVisitorHash({
      ip: '203.0.113.2',
      userAgent: 'UA-1',
      listingId: 'lid-1',
    });
    const c = computeVisitorHash({
      ip: '203.0.113.1',
      userAgent: 'UA-2',
      listingId: 'lid-1',
    });
    const d = computeVisitorHash({
      ip: '203.0.113.1',
      userAgent: 'UA-1',
      listingId: 'lid-2',
    });
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1).not.toBe(c);
    expect(a1).not.toBe(d);
    expect(a1).toHaveLength(64); // sha256 hex
  });
});

describe('recordListingEvent — dedupe behaviour', () => {
  beforeEach(clearAll);
  afterAll(clearAll);

  it('dedupes a second view from the same visitor within 1h', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const visitor = 'visitor-A';
    const r1 = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: visitor,
    });
    const r2 = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: visitor,
    });
    expect(r1.status).toBe('inserted');
    expect(r2.status).toBe('deduped');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(1);
  });

  it('lets a view through once the 1h window has passed', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const visitor = 'visitor-B';
    const now = new Date();
    const earlier = new Date(now.getTime() - (VIEW_DEDUPE_WINDOW_MS + 60_000));
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: visitor,
      now: earlier,
    });
    const second = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: visitor,
      now,
    });
    expect(second.status).toBe('inserted');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(2);
  });

  // L21: CTA events (wa_click/contact_open/...) used to insert unconditionally,
  // letting a 1 req/s prober inflate the agent's private analytics. Apply a
  // COARSE per-(listing, visitor, kind) window so trivial inflation collapses
  // while legitimately distinct taps (different visitor / later window) count.
  it('dedupes a second wa_click from the same visitor within the window', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const visitor = 'visitor-C';
    const r1 = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: visitor,
    });
    const r2 = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: visitor,
    });
    expect(r1.status).toBe('inserted');
    expect(r2.status).toBe('deduped');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(1);
  });

  it('still records a wa_click from a DIFFERENT visitor on the same listing', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const a = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: 'visitor-C1',
    });
    const b = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: 'visitor-C2',
    });
    expect(a.status).toBe('inserted');
    expect(b.status).toBe('inserted');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(2);
  });

  it('lets a wa_click through once the dedupe window has passed', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const visitor = 'visitor-C3';
    const now = new Date();
    const earlier = new Date(now.getTime() - (VIEW_DEDUPE_WINDOW_MS + 60_000));
    const first = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: visitor,
      now: earlier,
    });
    const second = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: visitor,
      now,
    });
    expect(first.status).toBe('inserted');
    expect(second.status).toBe('inserted');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(2);
  });

  it('dedupes per-kind: a wa_click does not suppress a contact_open from the same visitor', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const visitor = 'visitor-D';
    const wa = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: visitor,
    });
    const contact = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'contact_open',
      visitorHash: visitor,
    });
    // Same kind repeated → deduped.
    const contact2 = await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'contact_open',
      visitorHash: visitor,
    });
    expect(wa.status).toBe('inserted');
    expect(contact.status).toBe('inserted');
    expect(contact2.status).toBe('deduped');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(2);
  });
});

describe('getListingAnalytics — aggregation', () => {
  beforeEach(clearAll);
  afterAll(clearAll);

  it('counts each kind in the last 30d and ignores older rows', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const now = new Date('2026-05-23T12:00:00Z');
    // 3 views (distinct visitors so dedupe doesn't bite), 2 wa, 1 contact
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: 'v1',
      now,
    });
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: 'v2',
      now,
    });
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: 'v3',
      now,
    });
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: 'v1',
      now,
    });
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'wa_click',
      visitorHash: 'v2',
      now,
    });
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'contact_open',
      visitorHash: 'v1',
      now,
    });
    // One row older than 30d — must be ignored.
    const ancient = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: 'v-old',
      now: ancient,
    });

    const analytics = await getListingAnalytics(listingId, { now });
    expect(analytics.counts).toEqual({
      view: 3,
      wa_click: 2,
      contact_open: 1,
    });
    expect(analytics.daily).toHaveLength(30);
    // The 'now' day should hold all 3 views.
    const today = now.toISOString().slice(0, 10);
    const todayBucket = analytics.daily.find((d) => d.date === today);
    expect(todayBucket?.views).toBe(3);
    // Every day in the window is represented (zero-filled).
    expect(analytics.daily.every((d) => typeof d.views === 'number')).toBe(
      true,
    );
  });

  it('returns zero counts and a zero-filled sparkline for an idle listing', async () => {
    const { listingId } = await seedAgentAndListing();
    const analytics = await getListingAnalytics(listingId);
    expect(analytics.counts).toEqual({
      view: 0,
      wa_click: 0,
      contact_open: 0,
    });
    expect(analytics.daily).toHaveLength(30);
    expect(analytics.daily.every((d) => d.views === 0)).toBe(true);
  });

  it('isolates per-listing aggregates (events for listing B do not leak into A)', async () => {
    const a = await seedAgentAndListing();
    const b = await seedAgentAndListing();
    await recordListingEvent({
      listingId: a.listingId,
      userId: a.user.id,
      kind: 'view',
      visitorHash: 'va',
    });
    await recordListingEvent({
      listingId: b.listingId,
      userId: b.user.id,
      kind: 'view',
      visitorHash: 'vb1',
    });
    await recordListingEvent({
      listingId: b.listingId,
      userId: b.user.id,
      kind: 'view',
      visitorHash: 'vb2',
    });
    const aA = await getListingAnalytics(a.listingId);
    const aB = await getListingAnalytics(b.listingId);
    expect(aA.counts.view).toBe(1);
    expect(aB.counts.view).toBe(2);
  });

  it('buckets a late-UTC view onto the next local day in Asia/Tokyo', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const now = new Date('2026-09-07T20:00:00.000Z');
    await recordListingEvent({
      listingId,
      userId: user.id,
      kind: 'view',
      visitorHash: 'tz-tokyo',
      now,
    });
    const tokyo = await getListingAnalytics(listingId, {
      now,
      timeZone: 'Asia/Tokyo',
    });
    const utc = await getListingAnalytics(listingId, {
      now,
      timeZone: 'UTC',
    });
    expect(tokyo.daily.find((d) => d.date === '2026-09-08')?.views).toBe(1);
    expect(tokyo.daily.find((d) => d.date === '2026-09-07')?.views).toBe(0);
    expect(utc.daily.find((d) => d.date === '2026-09-07')?.views).toBe(1);
    expect(utc.daily.find((d) => d.date === '2026-09-08')?.views ?? 0).toBe(0);
  });
});

describe('POST /api/listings/[id]/track', () => {
  // Import lazily so the rate-limit mock above is in effect before the
  // route's module code runs.
  let POST: typeof import('../src/app/api/listings/[id]/track/route').POST;
  beforeAll(async () => {
    const mod = await import('../src/app/api/listings/[id]/track/route');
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
        'user-agent': 'test-ua',
        'accept-language': 'en-US,en;q=0.8',
      },
      body: JSON.stringify(body),
    });
  }

  it('400 bad_kind for an unrecognised event kind', async () => {
    const { listingId } = await seedAgentAndListing();
    const res = await POST(makeRequest({ kind: 'pageview' }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('bad_kind');
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(0);
  });

  it('400 invalid_json for non-JSON bodies', async () => {
    const { listingId } = await seedAgentAndListing();
    const req = new Request('http://test.local/api/listings/x/track', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    const res = await POST(req, {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('invalid_json');
  });

  it('404 unknown_listing when the id is not in the db', async () => {
    // A valid UUID format that does not exist in the DB.
    const fakeId = '00000000-0000-0000-0000-000000000001';
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: fakeId }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('unknown_listing');
  });

  // L4: a malformed (non-UUID) id must not be passed into eq(listings.id, ...)
  // — the uuid column would make Postgres raise 22P02 → a bare HTTP 500.
  // Validate up front and return the route's intended 404 unknown_listing
  // without touching the DB or recording anything.
  it('404 unknown_listing (not 500) for a malformed, non-UUID id', async () => {
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('unknown_listing');
    expect(await db.select().from(listingEvents)).toHaveLength(0);
  });

  it('204 + persists a row for a happy-path view beacon', async () => {
    const { user, listingId } = await seedAgentAndListing();
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: listingId }),
    });
    expect(res.status).toBe(204);
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('view');
    expect(rows[0]?.userId).toBe(user.id);
    expect(rows[0]?.locale).toBe('en-US');
  });

  // L21: same browser (→ same visitorHash) hitting the same CTA twice within
  // the window collapses to ONE row; a different kind from the same browser
  // still records. Two wa_click + one contact_open from one prober → 2 rows.
  it('coarsely dedupes repeated same-visitor CTA beacons (per kind)', async () => {
    const { listingId } = await seedAgentAndListing();
    await POST(makeRequest({ kind: 'wa_click' }), {
      params: Promise.resolve({ id: listingId }),
    });
    await POST(makeRequest({ kind: 'wa_click' }), {
      params: Promise.resolve({ id: listingId }),
    });
    await POST(makeRequest({ kind: 'contact_open' }), {
      params: Promise.resolve({ id: listingId }),
    });
    const rows = await db.select().from(listingEvents);
    expect(rows).toHaveLength(2);
    const kinds = rows.map((r) => r.kind).sort();
    expect(kinds).toEqual(['contact_open', 'wa_click']);
  });

  // D-f (L29): the listing id is rendered into public /p HTML, so anyone can
  // POST this beacon. It must not record analytics for listings that aren't
  // publicly live — draft/archived/sample — or the agent's private analytics
  // panel gets polluted with events on listings no visitor can actually see.
  it('404s and records nothing for a draft listing', async () => {
    const { user } = await seedAgentAndListing();
    const [draft] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `lst-${rnd()}`,
        status: 'draft',
        addressFull: 'Draft St 1',
      })
      .returning();
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: draft!.id }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(listingEvents)).toHaveLength(0);
  });

  it('404s and records nothing for a sample listing (even when active)', async () => {
    const { user } = await seedAgentAndListing();
    const [sample] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `lst-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'Sample St 1',
      })
      .returning();
    const res = await POST(makeRequest({ kind: 'view' }), {
      params: Promise.resolve({ id: sample!.id }),
    });
    expect(res.status).toBe(404);
    expect(await db.select().from(listingEvents)).toHaveLength(0);
  });
});
