import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@reeltor/scheduling', () => ({ computeOpenSlots: vi.fn() }));

// M6: the slots endpoint is public + anonymous, so it must be rate-limited by
// client IP. Mock @/lib/rate-limit to record the keys checked and let a test
// opt into denying a key prefix (mirrors the viewings route test). The IP is
// stubbed to a stable value so the per-IP key is deterministic.
let denyKeyPrefix: string | null = null;
const rateLimitKeys: string[] = [];
vi.mock('@/lib/rate-limit', () => ({
  clientIpFromHeaders: () => '203.0.113.99',
  checkRateLimit: async (key: string, _limit: number, windowS: number) => {
    rateLimitKeys.push(key);
    if (denyKeyPrefix && key.startsWith(denyKeyPrefix)) {
      return { allowed: false, count: 99, retryAfter: windowS };
    }
    return { allowed: true, count: 1, retryAfter: windowS };
  },
}));

// Table-aware db stub: the route selects the listing row (userId, accepts,
// status, isPublished, isSample). A test sets `listingRow` to control what the route sees.
let listingRow: Record<string, unknown> | undefined;
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return {
    ...actual,
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: () => (listingRow ? [listingRow] : []) }) }) }),
      // _setup.ts afterEach cleanup calls db.delete(...); this suite uses a pure
      // mock (no real DB), so make it a harmless no-op chain.
      delete: () => ({ where: () => Promise.resolve(undefined) }),
    },
  };
});

import { GET } from './route';
import { computeOpenSlots } from '@reeltor/scheduling';

beforeEach(() => {
  listingRow = undefined;
  denyKeyPrefix = null;
  rateLimitKeys.length = 0;
  (computeOpenSlots as any).mockReset();
});

describe('GET /api/listings/:id/slots', () => {
  it('returns 200 with slots for an active, bookable, non-sample listing', async () => {
    listingRow = {
      userId: 'u1',
      accepts: true,
      status: 'active',
      isPublished: true,
      isSample: false,
      isDemo: false,
    };
    (computeOpenSlots as any).mockResolvedValue([]);
    const res = await GET(
      new Request('http://x/api/listings/11111111-1111-1111-1111-111111111111/slots'),
      { params: Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' }) } as any,
    );
    expect(res.status).toBe(200);
  });

  // M6: the endpoint is anonymous + uncapped, so it must rate-limit by client
  // IP (keyed per listing). On exhaustion it returns 429 with a Retry-After
  // header, BEFORE the listing DB query runs.
  it('429s with Retry-After when the per-IP rate limit is exceeded', async () => {
    denyKeyPrefix = 'slots:';
    // A row exists, but the rate-limit gate runs first and short-circuits.
    listingRow = { userId: 'u1', accepts: true, status: 'active', isPublished: true, isSample: false };
    const res = await GET(
      new Request('http://x/api/listings/22222222-2222-2222-2222-222222222222/slots'),
      { params: Promise.resolve({ id: '22222222-2222-2222-2222-222222222222' }) } as any,
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    // The gate runs before any slot computation.
    expect(computeOpenSlots).not.toHaveBeenCalled();
    // The per-IP+listing key was checked.
    expect(rateLimitKeys.some((k) => k.startsWith('slots:'))).toBe(true);
  });

  it('404s when the listing is missing', async () => {
    listingRow = undefined;
    const res = await GET(
      new Request('http://x/api/listings/33333333-3333-3333-3333-333333333333/slots'),
      { params: Promise.resolve({ id: '33333333-3333-3333-3333-333333333333' }) } as any,
    );
    expect(res.status).toBe(404);
  });

  // L35: a sample listing (onboarding demo seed) is active and may accept
  // viewings, but its slots must NOT be served publicly — and computeOpenSlots
  // must never even run for it.
  it('404s for a sample listing even when active and accepting viewings', async () => {
    listingRow = {
      userId: 'u1',
      accepts: true,
      status: 'active',
      isPublished: true,
      isSample: true,
      isDemo: false,
    };
    const res = await GET(
      new Request('http://x/api/listings/44444444-4444-4444-4444-444444444444/slots'),
      { params: Promise.resolve({ id: '44444444-4444-4444-4444-444444444444' }) } as any,
    );
    expect(res.status).toBe(404);
    expect(computeOpenSlots).not.toHaveBeenCalled();
  });

  // F-027: isDemo showcase listings are excluded from public /p booking UI via
  // isPubliclyServeable; the slots API must match so a known UUID cannot leak
  // the demo agent's calendar.
  it('404s for an isDemo listing even when active and accepting viewings', async () => {
    listingRow = {
      userId: 'u1',
      accepts: true,
      status: 'active',
      isPublished: true,
      isSample: false,
      isDemo: true,
    };
    const res = await GET(
      new Request('http://x/api/listings/55555555-5555-4555-8555-555555555555/slots'),
      { params: Promise.resolve({ id: '55555555-5555-4555-8555-555555555555' }) } as any,
    );
    expect(res.status).toBe(404);
    expect(computeOpenSlots).not.toHaveBeenCalled();
  });

  // L4: a malformed (non-UUID) id must NOT reach the Postgres uuid column
  // (which would raise 22P02 → a bare HTTP 500). Validate the path param up
  // front and return the route's intended 404 (bookings unavailable) — never
  // hitting the DB or computeOpenSlots.
  it('404s (not 500) for a malformed, non-UUID id without touching the DB', async () => {
    // A row would be served if we got that far — prove the guard short-circuits.
    listingRow = { userId: 'u1', accepts: true, status: 'active', isPublished: true, isSample: false };
    const res = await GET(new Request('http://x/api/listings/not-a-uuid/slots'), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    } as any);
    expect(res.status).toBe(404);
    expect(computeOpenSlots).not.toHaveBeenCalled();
  });

  // A valid-but-unknown UUID still resolves to the existing 404 (the DB lookup
  // runs and finds nothing).
  it('404s for a well-formed UUID that does not exist', async () => {
    listingRow = undefined;
    const res = await GET(
      new Request('http://x/api/listings/00000000-0000-0000-0000-000000000001/slots'),
      { params: Promise.resolve({ id: '00000000-0000-0000-0000-000000000001' }) } as any,
    );
    expect(res.status).toBe(404);
  });
});
