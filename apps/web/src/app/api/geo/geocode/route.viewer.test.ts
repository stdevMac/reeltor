import { beforeEach, describe, expect, it, vi } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const rateLimitMock = vi.hoisted(() => vi.fn());
const geocodeMock = vi.hoisted(() => vi.fn());
const acquireLeaseMock = vi.hoisted(() => vi.fn());
const finalizeLeaseMock = vi.hoisted(() => vi.fn());
const abortLeaseMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(() => class ViewerReadOnlyError extends Error {});

vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn().mockResolvedValue({ id: 'viewer-1' }) }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...args: unknown[]) => rateLimitMock(...args) }));
vi.mock('@reeltor/listings/geo', () => ({ geocode: (...args: unknown[]) => geocodeMock(...args) }));
vi.mock('@reeltor/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reeltor/db')>()),
  acquireWorkspaceMutationLease: (...args: unknown[]) => acquireLeaseMock(...args),
  finalizeWorkspaceMutation: (...args: unknown[]) => finalizeLeaseMock(...args),
  abortWorkspaceMutationLease: (...args: unknown[]) => abortLeaseMock(...args),
}));

import { POST } from './route';

describe('POST /api/geo/geocode Viewer authority', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    rateLimitMock.mockReset();
    geocodeMock.mockReset();
    const lease = {
      userId: 'viewer-1', leaseToken: 'geocode-lease', authorityEpoch: 0n,
      operationKey: 'geocode:123 Main St', kind: 'geocode',
      scope: { kind: 'personal', userId: 'viewer-1' },
    };
    acquireLeaseMock.mockReset().mockResolvedValue(lease);
    finalizeLeaseMock.mockReset().mockImplementation(
      async (_lease: unknown, callback: (tx: unknown) => Promise<unknown>) => callback({}),
    );
    abortLeaseMock.mockReset().mockResolvedValue(undefined);
  });

  it('denies before rate limiting or provider work', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const res = await POST(new Request('http://x/api/geo/geocode', {
      method: 'POST',
      body: JSON.stringify({ query: '123 Main St' }),
    }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(rateLimitMock).not.toHaveBeenCalled();
    expect(geocodeMock).not.toHaveBeenCalled();
  });

  it('holds a short authority lease across provider work', async () => {
    assertNotViewerMock.mockResolvedValue({ user: { id: 'viewer-1' }, org: null });
    rateLimitMock.mockResolvedValue({ allowed: true, retryAfter: 0 });
    geocodeMock.mockResolvedValue({ lat: 1, lng: 2, displayName: '123 Main St' });

    const res = await POST(new Request('http://x/api/geo/geocode', {
      method: 'POST',
      body: JSON.stringify({ query: '123 Main St' }),
    }));

    expect(res.status).toBe(200);
    expect(acquireLeaseMock).toHaveBeenCalledWith('viewer-1', {
      operationKey: 'geocode:123 Main St',
      kind: 'geocode',
      reservedTtlMs: 30_000,
    });
    expect(finalizeLeaseMock).toHaveBeenCalledTimes(1);
    expect(acquireLeaseMock.mock.invocationCallOrder[0]).toBeLessThan(
      geocodeMock.mock.invocationCallOrder[0]!,
    );
  });
});
