import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureUser = vi.fn();
const loadImportForCurrentWorkspace = vi.fn();

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: (...args: unknown[]) => ensureUser(...args),
}));
vi.mock('@/lib/listing-import', () => ({
  loadImportForCurrentWorkspace: (...args: unknown[]) =>
    loadImportForCurrentWorkspace(...args),
}));

import { GET } from './route';

describe('GET /api/listings/import-from-url/[id]/status', () => {
  beforeEach(() => {
    ensureUser.mockReset();
    loadImportForCurrentWorkspace.mockReset();
    ensureUser.mockResolvedValue({ id: 'u1' });
  });

  it('does not leak raw worker error strings to the client on failure', async () => {
    loadImportForCurrentWorkspace.mockResolvedValue({
      status: 'failed',
      error: 'playwright timeout at https://internal-proxy.example/secret',
      payload: { photoStatus: null },
    });

    const res = await GET(new Request('http://localhost/api'), {
      params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('failed');
    expect(body.error).toBe('import_failed');
    expect(JSON.stringify(body)).not.toContain('playwright');
    expect(JSON.stringify(body)).not.toContain('internal-proxy');
  });

  it('returns null error when scrape succeeded', async () => {
    loadImportForCurrentWorkspace.mockResolvedValue({
      status: 'succeeded',
      error: null,
      payload: { photoStatus: 'pending' },
    });
    const res = await GET(new Request('http://localhost/api'), {
      params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }),
    });
    const body = await res.json();
    expect(body).toEqual({
      status: 'succeeded',
      photoStatus: 'pending',
      error: null,
      failureCode: null,
    });
  });

  it('returns a closed failureCode taxonomy on scrape failure', async () => {
    loadImportForCurrentWorkspace.mockResolvedValue({
      status: 'failed',
      error: 'playwright timeout at https://internal-proxy.example/secret',
      payload: { photoStatus: null, failureCode: 'blocked_by_portal' },
    });
    const res = await GET(new Request('http://localhost/api'), {
      params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }),
    });
    const body = await res.json();
    expect(body).toEqual({
      status: 'failed',
      photoStatus: null,
      error: 'import_failed',
      failureCode: 'blocked_by_portal',
    });
  });
});
