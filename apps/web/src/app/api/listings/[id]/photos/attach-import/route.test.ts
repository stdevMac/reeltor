import { describe, expect, it, vi, beforeEach } from 'vitest';

const ensureUser = vi.fn();
const loadImport = vi.fn();
const attach = vi.fn();

vi.mock('@/lib/ensure-user', () => ({ ensureUser: () => ensureUser() }));
vi.mock('@/lib/org-context', async () => {
  const actual = await vi.importActual<typeof import('@/lib/org-context')>(
    '@/lib/org-context',
  );
  return { ...actual, assertNotViewer: vi.fn(async () => ({ scope: { kind: 'personal' } })) };
});
vi.mock('@/lib/listing-import', () => ({
  loadImportForCurrentWorkspace: (...a: unknown[]) => loadImport(...a),
}));
vi.mock('@/lib/listing-photo-creation', () => ({
  attachCreatedListingPhotos: (...a: unknown[]) => attach(...a),
}));

const { POST } = await import('./route');

beforeEach(() => {
  ensureUser.mockReset();
  loadImport.mockReset();
  attach.mockReset();
  ensureUser.mockResolvedValue({ id: 'user-1' });
  attach.mockResolvedValue({ ok: true, attached: 2 });
});

function req(body: unknown) {
  return new Request('http://localhost/api/listings/l1/photos/attach-import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }) };

describe('POST /api/listings/[id]/photos/attach-import', () => {
  const importId = '11111111-1111-1111-1111-111111111111';

  it('attaches the import rows downloaded photos to the listing', async () => {
    loadImport.mockResolvedValue({
      id: importId,
      status: 'succeeded',
      payload: {
        photoStatus: 'done',
        downloadedPhotos: [
          { sourceUrl: 'https://cdn/a.jpg', r2Key: 'imports/user-1/a.jpg' },
          { sourceUrl: 'https://cdn/b.jpg', r2Key: 'imports/user-1/b.jpg' },
        ],
      },
    });
    const res = await POST(req({ importId }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ attached: 2 });
    expect(attach).toHaveBeenCalledWith({
      userId: 'user-1',
      listingId: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f',
      imported: [
        { r2Key: 'imports/user-1/a.jpg' },
        { r2Key: 'imports/user-1/b.jpg' },
      ],
      uploaded: [],
    });
  });

  it('404s an import that does not belong to the caller workspace', async () => {
    loadImport.mockResolvedValue(null);
    const res = await POST(
      req({ importId: '22222222-2222-2222-2222-222222222222' }),
      ctx,
    );
    expect(res.status).toBe(404);
    expect(attach).not.toHaveBeenCalled();
  });

  it('409s while the photo download is still running', async () => {
    loadImport.mockResolvedValue({
      id: importId,
      status: 'succeeded',
      payload: { photoStatus: 'downloading', downloadedPhotos: [] },
    });
    const res = await POST(req({ importId }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'photos_not_ready' });
  });
});
