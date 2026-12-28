import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi
    .fn()
    .mockResolvedValue({
      id: 'user1',
      email: 'a@x.test',
      locale: 'en',
      brandName: null,
    }),
}));

const { mockRateLimit } = vi.hoisted(() => ({
  mockRateLimit: vi.fn(),
}));
const { assertNotViewerMock, ViewerReadOnlyError } = vi.hoisted(() => ({
  assertNotViewerMock: vi.fn(),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mockRateLimit }));

// Render helpers are CPU-heavy (Satori/PNG); stub them so the test exercises
// only the gating, and so a passing request doesn't actually rasterize.
vi.mock('@reeltor/media/overlay', () => ({
  renderOverlayPng: vi.fn().mockResolvedValue(Buffer.from('png')),
}));
vi.mock('@reeltor/media/closing-card', () => ({
  renderClosingCardPng: vi.fn().mockResolvedValue(Buffer.from('png')),
}));
vi.mock('@reeltor/media/closing-templates', () => ({
  CLOSING_TEMPLATES: ['minimal-dark'],
  DEFAULT_CLOSING_TEMPLATE: 'minimal-dark',
  isClosingTemplate: () => true,
}));
vi.mock('@reeltor/media/voiceover', () => ({ buildScript: () => 'script' }));
vi.mock('@reeltor/media/voiceover-i18n', () => ({
  localeToLang: () => 'en',
  SUPPORTED_LANGUAGES: ['en', 'es', 'pt'],
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn().mockResolvedValue('https://cdn/x.jpg'),
}));

const { listingRows, photoRows, acquireLeaseMock, finalizeLeaseMock, abortLeaseMock } = vi.hoisted(() => ({
  listingRows: {
    current: [
      {
        id: 'L1',
        userId: 'user1',
        addressPublicPart: 'Centro',
        addressFull: null,
        currency: 'USD',
        priceCents: 100000,
        beds: 2,
        baths: 1,
        m2: 80,
        isSample: false,
        market: 'en-US',
      },
    ],
  },
  photoRows: {
    current: [{ id: 'p1', r2Key: 'k1', touchedUpR2Key: null, orderIndex: 0 }],
  },
  acquireLeaseMock: vi.fn(),
  finalizeLeaseMock: vi.fn(),
  abortLeaseMock: vi.fn(),
}));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  // select().from(listings) → listing row; from(listingPhotos) → photos;
  // from(agentProfile) → profile row.
  return {
    ...actual,
    // The route resolves the (company-or-personal) brand via resolveBrandName,
    // which would otherwise run a real getOrgContext query against the mocked
    // user id. This gating test only cares that a valid request 200s, so stub it
    // to the test user's personal brand (null) — the pre-brand-inheritance value.
    resolveBrandName: vi.fn().mockResolvedValue(null),
    loadWhatsappPairing: vi.fn().mockResolvedValue({ publicE164: null }),
    resolveWorkspaceScope: vi.fn().mockResolvedValue({
      kind: 'personal',
      userId: 'user1',
    }),
    acquireWorkspaceMutationLease: (...args: unknown[]) => acquireLeaseMock(...args),
    finalizeWorkspaceMutation: (...args: unknown[]) => finalizeLeaseMock(...args),
    abortWorkspaceMutationLease: (...args: unknown[]) => abortLeaseMock(...args),
    db: {
      select: () => ({
        from: (table: any) => {
          if (table === actual.listingPhotos) {
            return { where: () => ({ orderBy: () => photoRows.current }) };
          }
          if (table === actual.agentProfile) {
            return {
              where: () => [
                {
                  displayName: 'Agent',
                  palette: {},
                  closingCardTemplate: 'minimal-dark',
                },
              ],
            };
          }
          return { where: () => listingRows.current };
        },
      }),
    },
  };
});

import { POST } from './route';

const callPreview = (id = 'L1') =>
  POST(new Request('http://x', { method: 'POST', body: '{}' }), {
    params: Promise.resolve({ id }),
  } as any);

describe('POST /api/listings/:id/video/preview gates (L42)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertNotViewerMock.mockReset().mockResolvedValue({ user: { id: 'user1' }, org: null });
    mockRateLimit
      .mockReset()
      .mockResolvedValue({ allowed: true, count: 1, retryAfter: 60 });
    listingRows.current = [
      {
        id: 'L1',
        userId: 'user1',
        addressPublicPart: 'Centro',
        addressFull: null,
        currency: 'USD',
        priceCents: 100000,
        beds: 2,
        baths: 1,
        m2: 80,
        isSample: false,
        market: 'en-US',
      },
    ];
    photoRows.current = [
      { id: 'p1', r2Key: 'k1', touchedUpR2Key: null, orderIndex: 0 },
    ];
    const lease = {
      userId: 'user1', leaseToken: 'preview-lease', authorityEpoch: 0n,
      operationKey: 'video-preview:L1', kind: 'video_preview',
      scope: { kind: 'personal', userId: 'user1' },
    };
    acquireLeaseMock.mockReset().mockResolvedValue(lease);
    abortLeaseMock.mockReset().mockResolvedValue(undefined);
    finalizeLeaseMock.mockReset().mockImplementation(
      async (_lease: unknown, callback: (tx: unknown) => Promise<unknown>) => callback({}),
    );
  });

  it('denies a Viewer before scope, rate, rendering, or storage work', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const { resolveWorkspaceScope } = await import('@reeltor/db');
    const { renderOverlayPng } = await import('@reeltor/media/overlay');
    const { publicDownload } = await import('@reeltor/storage-notify/r2');
    vi.mocked(resolveWorkspaceScope).mockClear();
    vi.mocked(renderOverlayPng).mockClear();
    vi.mocked(publicDownload).mockClear();

    const res = await callPreview();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(resolveWorkspaceScope).not.toHaveBeenCalled();
    expect(mockRateLimit).not.toHaveBeenCalled();
    expect(renderOverlayPng).not.toHaveBeenCalled();
    expect(publicDownload).not.toHaveBeenCalled();
  });

  it('429s when rate-limited', async () => {
    mockRateLimit.mockResolvedValue({
      allowed: false,
      count: 99,
      retryAfter: 42,
    });
    const res = await callPreview();
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    const body = await res.json();
    expect(body.error).toBe('rate_limited');
  });

  it('keys the rate limit per user and acquires a workspace mutation lease for a valid request', async () => {
    const res = await callPreview();
    expect(res.status).toBe(200);
    expect(mockRateLimit).toHaveBeenCalledWith(
      expect.stringContaining('user1'),
      expect.any(Number),
      expect.any(Number),
    );
    expect(acquireLeaseMock).toHaveBeenCalledWith('user1', {
      operationKey: 'video-preview:L1',
      kind: 'video_preview',
      reservedTtlMs: 60_000,
    });
    expect(finalizeLeaseMock).toHaveBeenCalledTimes(1);
    expect(abortLeaseMock).not.toHaveBeenCalled();
    const { renderOverlayPng } = await import('@reeltor/media/overlay');
    expect(acquireLeaseMock.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(renderOverlayPng).mock.invocationCallOrder[0]!,
    );
  });

  it('aborts the reserved lease when overlay rendering fails after acquire', async () => {
    const { renderOverlayPng } = await import('@reeltor/media/overlay');
    vi.mocked(renderOverlayPng).mockRejectedValueOnce(new Error('overlay boom'));

    await expect(callPreview()).rejects.toThrow('overlay boom');

    expect(abortLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'preview-lease' }),
    );
    expect(finalizeLeaseMock).not.toHaveBeenCalled();
  });

  it('aborts the reserved lease when closing-card rendering fails after acquire', async () => {
    const { renderClosingCardPng } = await import('@reeltor/media/closing-card');
    vi.mocked(renderClosingCardPng).mockRejectedValueOnce(new Error('card boom'));

    await expect(callPreview()).rejects.toThrow('card boom');

    expect(abortLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'preview-lease' }),
    );
    expect(finalizeLeaseMock).not.toHaveBeenCalled();
  });

  it('finalizes when an individual thumbnail download soft-fails', async () => {
    const { publicDownload } = await import('@reeltor/storage-notify/r2');
    vi.mocked(publicDownload).mockRejectedValueOnce(new Error('download soft fail'));

    const res = await callPreview();

    expect(res.status).toBe(200);
    expect((await res.json()).thumbnails).toEqual([]);
    expect(finalizeLeaseMock).toHaveBeenCalledTimes(1);
    expect(abortLeaseMock).not.toHaveBeenCalled();
  });

  it('aborts when thumbnail preparation throws before the soft-failure boundary', async () => {
    photoRows.current = [
      {
        id: 'p1',
        get r2Key(): string {
          throw new Error('download prep boom');
        },
        touchedUpR2Key: null,
        orderIndex: 0,
      } as any,
    ];

    await expect(callPreview()).rejects.toThrow('download prep boom');

    expect(abortLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'preview-lease' }),
    );
    expect(finalizeLeaseMock).not.toHaveBeenCalled();
  });

  it('maps a lost finalization lease and still attempts safe abort cleanup', async () => {
    const { WorkspaceMutationLeaseLostError } = await import('@reeltor/db');
    finalizeLeaseMock.mockRejectedValueOnce(new WorkspaceMutationLeaseLostError());

    const res = await callPreview();

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'authority_changed' });
    expect(abortLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({ leaseToken: 'preview-lease' }),
    );
  });
});
