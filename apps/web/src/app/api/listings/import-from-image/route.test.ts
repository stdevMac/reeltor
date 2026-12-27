import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn().mockResolvedValue({ id: 'u1' }) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, count: 1, retryAfter: 0 }),
}));
const getAppAccess = vi.fn();
vi.mock('@/lib/team-access', () => ({ getAppAccess: (...a: unknown[]) => getAppAccess(...a) }));
const importCapState = vi.fn();
vi.mock('@/lib/import-cap', () => ({ importCapState: (...a: unknown[]) => importCapState(...a) }));
const assertNotViewer = vi.fn();
vi.mock('@/lib/org-context', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  assertNotViewer: (...a: unknown[]) => assertNotViewer(...a),
}));
const reserveClassifications = vi.fn();
vi.mock('@reeltor/db', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  db: { transaction: (fn: (tx: unknown) => unknown) => fn({}) },
  reserveClassifications: (...a: unknown[]) => reserveClassifications(...a),
  classificationCapForWorkspace: () => 750,
}));
const extractListingFromImage = vi.fn();
const isFlyerImportConfigured = vi.fn();
vi.mock('@reeltor/storage-notify/listing-from-image', () => ({
  extractListingFromImage: (...a: unknown[]) => extractListingFromImage(...a),
  isFlyerImportConfigured: () => isFlyerImportConfigured(),
  ACCEPTED_FLYER_MIME_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
  MAX_FLYER_BYTES: 8 * 1024 * 1024,
  FlyerExtractionError: class FlyerExtractionError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));
const createImageImport = vi.fn();
vi.mock('@/lib/listing-import', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  createImageImport: (...a: unknown[]) => createImageImport(...a),
}));

import { POST } from './route';

function req(mime = 'image/jpeg', bytes = new Uint8Array([1, 2, 3])): Request {
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: mime }), 'flyer.jpg');
  return new Request('http://localhost/api/listings/import-from-image', {
    method: 'POST',
    body: form,
  });
}

describe('POST /api/listings/import-from-image', () => {
  beforeEach(() => {
    assertNotViewer.mockResolvedValue({ scope: { kind: 'personal', userId: 'u1' } });
    getAppAccess.mockResolvedValue({
      hasAccess: true,
      plan: 'solo',
      entitledPlan: 'solo',
    });
    isFlyerImportConfigured.mockResolvedValue(true);
    importCapState.mockResolvedValue({ allowed: true, cap: 25, used: 1 });
    reserveClassifications.mockResolvedValue({ granted: 1, used: 1, cap: 750 });
    extractListingFromImage.mockResolvedValue({
      listing: { source: 'flyer', address: 'Rua X 1', priceCents: 100, photos: [] },
      needsReview: ['priceCents'],
    });
    createImageImport.mockResolvedValue({ id: 'imp-1' });
  });
  afterEach(() => vi.clearAllMocks());

  it('creates a succeeded draft import and returns its id', async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ id: 'imp-1', status: 'succeeded' });
    expect(createImageImport).toHaveBeenCalledTimes(1);
  });

  it('spends one unit of the shared vision budget before calling the provider', async () => {
    await POST(req());
    expect(reserveClassifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: 'u1', count: 1, cap: 750 }),
    );
    const orderOk =
      reserveClassifications.mock.invocationCallOrder[0]! <
      extractListingFromImage.mock.invocationCallOrder[0]!;
    expect(orderOk).toBe(true);
  });

  it('returns 429 and never calls the provider when the budget is exhausted', async () => {
    reserveClassifications.mockResolvedValue({ granted: 0, used: 750, cap: 750 });
    const res = await POST(req());
    expect(res.status).toBe(429);
    await expect(res.json()).resolves.toMatchObject({ error: 'vision_budget_exhausted' });
    expect(extractListingFromImage).not.toHaveBeenCalled();
  });

  it('says so, and spends nothing, when no vision model is configured', async () => {
    isFlyerImportConfigured.mockResolvedValue(false);
    const res = await POST(req());
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'vision_not_configured' });
    expect(reserveClassifications).not.toHaveBeenCalled();
    expect(extractListingFromImage).not.toHaveBeenCalled();
  });

  it('rejects a PDF with 415 before spending anything', async () => {
    const res = await POST(req('application/pdf'));
    expect(res.status).toBe(415);
    expect(reserveClassifications).not.toHaveBeenCalled();
  });

  it('blocks viewers with 403', async () => {
    const { ViewerReadOnlyError } = await import('@/lib/org-context');
    assertNotViewer.mockRejectedValueOnce(new ViewerReadOnlyError());
    expect((await POST(req())).status).toBe(403);
  });

  it('surfaces an extraction failure as 502 without creating an import', async () => {
    const { FlyerExtractionError } = await import('@reeltor/storage-notify/listing-from-image');
    extractListingFromImage.mockRejectedValue(
      new FlyerExtractionError('openrouter_http_error', 'boom'),
    );
    const res = await POST(req());
    expect(res.status).toBe(502);
    expect(createImageImport).not.toHaveBeenCalled();
  });
});
