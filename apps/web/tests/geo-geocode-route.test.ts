/**
 * POST /api/geo/geocode — forward-geocode an address for the listing picker.
 *
 * Asserts auth gating, rate limiting, body validation, the market pass-through
 * to @reeltor/geo, and the null-result (not-an-error) shape.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn(async () => ({ id: 'user-1', email: 'a@b.com' })),
}));

vi.mock('@/lib/org-context', () => ({
  assertNotViewer: vi.fn(async () => ({
    user: { id: 'user-1', email: 'a@b.com' },
    org: null,
  })),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
}));

vi.mock('@reeltor/listings/geo', () => ({
  geocode: vi.fn(async () => ({
    lat: -34.5879,
    lng: -58.4192,
    displayName: 'Recoleta, CABA, Argentina',
    confidence: 0.6,
  })),
}));

vi.mock('@reeltor/db', () => ({
  acquireWorkspaceMutationLease: vi.fn(async () => ({
    userId: 'user-1',
    operationKey: 'geocode:test',
    authorityEpoch: 1n,
    leaseToken: 'lease-token',
  })),
  finalizeWorkspaceMutation: vi.fn(async (_lease, fn) => fn({})),
  abortWorkspaceMutationLease: vi.fn(async () => undefined),
  WorkspaceMutationInProgressError: class WorkspaceMutationInProgressError extends Error {},
  WorkspaceMutationLeaseLostError: class WorkspaceMutationLeaseLostError extends Error {},
  WorkspaceMutationViewerError: class WorkspaceMutationViewerError extends Error {},
}));

import { POST } from '@/app/api/geo/geocode/route';
import { ensureUser } from '@/lib/ensure-user';
import { checkRateLimit } from '@/lib/rate-limit';
import { geocode } from '@reeltor/listings/geo';

function req(body: unknown): Request {
  return new Request('http://localhost/api/geo/geocode', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

describe('POST /api/geo/geocode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ensureUser).mockResolvedValue({ id: 'user-1', email: 'a@b.com' } as never);
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, retryAfter: 1 });
    vi.mocked(geocode).mockResolvedValue({
      lat: -34.5879,
      lng: -58.4192,
      displayName: 'Recoleta, CABA, Argentina',
      confidence: 0.6,
    });
  });

  it('returns a pin for a valid query', async () => {
    const res = await POST(req({ query: 'Av. Santa Fe 1234, CABA', market: 'AR' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lat).toBeCloseTo(-34.5879, 4);
    expect(body.lng).toBeCloseTo(-58.4192, 4);
    expect(body.displayName).toMatch(/Recoleta/);
  });

  it('passes the market through to the geocoder', async () => {
    await POST(req({ query: 'Palermo', market: 'AR' }));
    expect(geocode).toHaveBeenCalledWith('Palermo', { market: 'AR' });
  });

  it('defaults market to null when omitted', async () => {
    await POST(req({ query: 'somewhere' }));
    expect(geocode).toHaveBeenCalledWith('somewhere', { market: null });
  });

  it('returns { result: null } (200, not an error) when nothing is found', async () => {
    vi.mocked(geocode).mockResolvedValue(null);
    const res = await POST(req({ query: 'zzzzz nowhere' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toBeNull();
  });

  it('401s when the caller is not signed in', async () => {
    vi.mocked(ensureUser).mockRejectedValue(new Error('no session'));
    const res = await POST(req({ query: 'x' }));
    expect(res.status).toBe(401);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('429s when rate-limited, without geocoding', async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false, count: 99, retryAfter: 30 });
    const res = await POST(req({ query: 'x' }));
    expect(res.status).toBe(429);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('400s on malformed JSON', async () => {
    const res = await POST(req('{ not json'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('invalid_body');
  });

  it('400s on an empty query', async () => {
    const res = await POST(req({ query: '' }));
    expect(res.status).toBe(400);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('400s on an invalid market value', async () => {
    const res = await POST(req({ query: 'x', market: 'XX' }));
    expect(res.status).toBe(400);
    expect(geocode).not.toHaveBeenCalled();
  });
});
