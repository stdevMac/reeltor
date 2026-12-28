import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn() }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: vi.fn(),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/import-cap', () => ({ importCapState: vi.fn() }));
vi.mock('@reeltor/db', () => ({
  createImportBatchWithExpandOutbox: vi.fn(),
  listImportBatchItems: vi.fn(),
  loadImportBatch: vi.fn(),
  resolveWorkspaceScope: vi.fn(),
  workspaceOrgId: vi.fn(() => null),
}));

const { ensureUser } = await import('@/lib/ensure-user');
const { assertNotViewer } = await import('@/lib/org-context');
const { checkRateLimit } = await import('@/lib/rate-limit');
const { importCapState } = await import('@/lib/import-cap');
const dbMod = await import('@reeltor/db');
const { POST } = await import(
  '@/app/api/listings/import-from-profile/route'
);
const { GET } = await import(
  '@/app/api/listings/import-from-profile/[id]/route'
);

function post(url: string): Request {
  return new Request('http://localhost/api/listings/import-from-profile', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

beforeEach(() => {
  vi.mocked(ensureUser).mockResolvedValue({ id: 'u1' } as never);
  vi.mocked(assertNotViewer).mockResolvedValue({
    scope: { kind: 'personal', userId: 'u1' },
  } as never);
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
  vi.mocked(importCapState).mockResolvedValue({
    allowed: true,
    cap: 100,
    used: 3,
  } as never);
  vi.mocked(dbMod.createImportBatchWithExpandOutbox).mockResolvedValue({
    id: 'b1',
  } as never);
  vi.mocked(dbMod.resolveWorkspaceScope).mockResolvedValue({
    kind: 'personal',
    userId: 'u1',
  } as never);
});

describe('POST /api/listings/import-from-profile', () => {
  it('creates a batch for a supported agency profile URL', async () => {
    const res = await POST(post('https://www.bayut.com/brokers/acme-1234'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'b1', status: 'pending' });
    expect(dbMod.createImportBatchWithExpandOutbox).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        source: 'bayut',
        orgId: null,
        profileUrl: 'https://www.bayut.com/brokers/acme-1234',
      }),
    );
  });

  it('rejects a portal we do not read yet', async () => {
    const res = await POST(post('https://www.olx.com.br/imoveis/agencia/acme'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'unsupported_profile_source' });
  });

  it('refuses when the per-cycle import cap is already spent', async () => {
    vi.mocked(importCapState).mockResolvedValue({
      allowed: false,
      cap: 25,
      used: 25,
    } as never);
    const res = await POST(post('https://www.bayut.com/brokers/acme-1234'));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: 'import_limit_exceeded',
      cap: 25,
      used: 25,
    });
  });
});

describe('GET /api/listings/import-from-profile/[id]', () => {
  it('returns per-URL state including the failure reason', async () => {
    vi.mocked(dbMod.loadImportBatch).mockResolvedValue({
      id: 'b1',
      status: 'queued',
      source: 'bayut',
      requestedCount: 2,
      queuedCount: 1,
      skippedCount: 1,
      failureCode: null,
    } as never);
    vi.mocked(dbMod.listImportBatchItems).mockResolvedValue([
      { url: 'https://www.bayut.com/property/details-1.html', status: 'queued', importStatus: 'failed', failureCode: 'blocked_by_portal' },
      { url: 'https://www.bayut.com/property/details-2.html', status: 'skipped_cap', importStatus: null, failureCode: null },
    ] as never);

    const res = await GET(new Request('http://localhost/x'), {
      params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }),
    });
    const body = await res.json();
    expect(body.status).toBe('queued');
    expect(body.items[0].failureCode).toBe('blocked_by_portal');
    expect(body.items[1].status).toBe('skipped_cap');
  });

  it('reads a foreign batch as null instead of leaking it', async () => {
    vi.mocked(dbMod.loadImportBatch).mockResolvedValue(null as never);
    const res = await GET(new Request('http://localhost/x'), {
      params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }),
    });
    expect((await res.json()).status).toBeNull();
  });
});
