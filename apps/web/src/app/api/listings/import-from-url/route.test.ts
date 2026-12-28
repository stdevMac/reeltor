import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { assertNotViewer, ViewerReadOnlyError } = vi.hoisted(() => ({
  assertNotViewer: vi.fn(),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {
    constructor(message = 'viewer role is read-only') {
      super(message);
      this.name = 'ViewerReadOnlyError';
    }
  },
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn().mockResolvedValue({ id: 'u1' }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi
    .fn()
    .mockResolvedValue({ allowed: true, count: 1, retryAfter: 0 }),
}));
const createImportWithScrapeOutbox = vi.fn();
vi.mock('@/lib/listing-import', () => ({
  detectSource: vi.fn().mockResolvedValue('zonaprop'),
  createImportWithScrapeOutbox: (...args: unknown[]) =>
    createImportWithScrapeOutbox(...args),
  ImportWorkspaceAuthorizationError: class ImportWorkspaceAuthorizationError extends Error {},
}));
vi.mock('@/lib/scrape-listing-queue', () => ({
  enqueueScrapeListing: vi.fn().mockResolvedValue(undefined),
}));
const importCapState = vi.fn();
vi.mock('@/lib/import-cap', () => ({
  importCapState: (...a: unknown[]) => importCapState(...a),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...a: unknown[]) => assertNotViewer(...a),
  ViewerReadOnlyError,
}));

function req(url: string): Request {
  return new Request('http://localhost/api/listings/import-from-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

describe('import-from-url — per-cycle cap', () => {
  beforeEach(() => {
    // Default: not a viewer (no-op). Individual tests override for the block case.
    assertNotViewer.mockResolvedValue({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
  });
  afterEach(() => vi.clearAllMocks());

  it('returns 403 viewer_read_only for a read-only member before any work', async () => {
    assertNotViewer.mockRejectedValueOnce(new ViewerReadOnlyError());
    const { POST } = await import('./route');
    const { detectSource } = await import('@/lib/listing-import');
    const res = await POST(req('https://www.zonaprop.com.ar/x'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(detectSource).not.toHaveBeenCalled();
    expect(createImportWithScrapeOutbox).not.toHaveBeenCalled();
  });

  it('returns 429 import_limit_exceeded when over cap (no row inserted)', async () => {
    importCapState.mockResolvedValue({ allowed: false, cap: 25, used: 25 });
    const { POST } = await import('./route');
    const res = await POST(req('https://www.zonaprop.com.ar/x'));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: 'import_limit_exceeded',
      cap: 25,
      used: 25,
    });
    expect(importCapState).toHaveBeenCalledWith('u1');
    expect(createImportWithScrapeOutbox).not.toHaveBeenCalled();
  });

  it('commits via outbox and best-effort enqueues when under cap', async () => {
    importCapState.mockResolvedValue({ allowed: true, cap: 25, used: 1 });
    createImportWithScrapeOutbox.mockResolvedValue({
      id: 'imp1',
      orgId: null,
      reused: false,
      normalizedUrl: 'https://www.zonaprop.com.ar/x',
    });
    const { POST } = await import('./route');
    const { enqueueScrapeListing } = await import('@/lib/scrape-listing-queue');
    const res = await POST(req('https://www.zonaprop.com.ar/x'));
    expect(res.status).toBe(200);
    expect(importCapState).toHaveBeenCalledWith('u1');
    expect(createImportWithScrapeOutbox).toHaveBeenCalledTimes(1);
    expect(createImportWithScrapeOutbox).toHaveBeenCalledWith({
      userId: 'u1',
      url: 'https://www.zonaprop.com.ar/x',
      scope: { kind: 'personal', userId: 'u1' },
      maxImports: 25,
    });
    expect(enqueueScrapeListing).toHaveBeenCalledWith(
      'imp1',
      'u1',
      null,
      'https://www.zonaprop.com.ar/x',
      { jobId: 'scrape-listing_imp1' },
    );
  });

  it('skips immediate enqueue when a pending import is reused (dedupe window)', async () => {
    importCapState.mockResolvedValue({ allowed: true, cap: null, used: 1 });
    createImportWithScrapeOutbox.mockResolvedValue({
      id: 'imp-existing',
      orgId: null,
      reused: true,
      normalizedUrl: 'https://www.zonaprop.com.ar/x',
    });
    const { POST } = await import('./route');
    const { enqueueScrapeListing } = await import('@/lib/scrape-listing-queue');
    const res = await POST(req('https://www.zonaprop.com.ar/x'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'imp-existing', status: 'pending' });
    expect(enqueueScrapeListing).not.toHaveBeenCalled();
  });

  it('still returns 200 when immediate enqueue fails (outbox owns recovery)', async () => {
    importCapState.mockResolvedValue({ allowed: true, cap: null, used: 1 });
    createImportWithScrapeOutbox.mockResolvedValue({
      id: 'imp-crash',
      orgId: null,
      reused: false,
      normalizedUrl: 'https://www.zonaprop.com.ar/x',
    });
    const { enqueueScrapeListing } = await import('@/lib/scrape-listing-queue');
    vi.mocked(enqueueScrapeListing).mockRejectedValueOnce(
      new Error('redis down'),
    );
    const { POST } = await import('./route');
    const res = await POST(req('https://www.zonaprop.com.ar/x'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'imp-crash', status: 'pending' });
  });
});
