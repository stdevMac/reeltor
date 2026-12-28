import { beforeEach, describe, expect, it, vi } from 'vitest';

// Focused unit coverage for the viewer read-only guard on the photo-mutation
// routes. These routes let a read-only team member (org_members.role='viewer')
// attach / edit / delete / reorder / classify photos on the org pool — the
// guard rejects them with 403 viewer_read_only BEFORE any DB or R2 work. Every
// dependency is mocked so this runs without Postgres.

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);

// A db proxy that throws if ANY query method is reached — proves the guard
// short-circuits before touching Postgres. Built via vi.hoisted so it exists
// before the hoisted vi.mock factory references it.
const dbThrows = vi.hoisted(() =>
  new Proxy(
    {},
    {
      get() {
        throw new Error('db must not be touched for a viewer');
      },
    },
  ),
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: ensureUserMock,
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock('@reeltor/db', () => ({
  db: dbThrows,
  listingPhotos: {},
  listings: {},
  insertOutbox: vi.fn(),
  WorkspaceMutationViewerError: class WorkspaceMutationViewerError extends Error {},
  resolveWorkspaceScope: vi.fn(async (userId: string) => ({
    kind: 'personal',
    userId,
  })),
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  deleteObject: vi.fn(),
  headObject: vi.fn(),
  publicDownload: vi.fn(),
}));
vi.mock('@/lib/r2-key-guard', () => ({ isOwnUploadKey: () => true }));
vi.mock('@/lib/upload-policy', () => ({
  evaluatePhotoAttachment: vi.fn(),
  photoAttachErrorBody: vi.fn(),
}));
vi.mock('@/lib/media-cleanup', () => ({
  collectPhotoMediaKeys: vi.fn(),
  enqueueMediaKeyCleanup: vi.fn(),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: vi.fn().mockResolvedValue({ hasAccess: true }),
}));
import { POST as attachPost } from './route';
import { PATCH as photoPatch, DELETE as photoDelete } from './[photoId]/route';
import { PATCH as reorderPatch } from './reorder/route';
import { POST as classifyPost } from './classify/route';

function jsonReq(body: unknown = {}): Request {
  return new Request('http://x', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const listingCtx = { params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f' }) };
const photoCtx = { params: Promise.resolve({ id: '0b5f3f0e-3f58-4d4e-9d7f-1c2b3a4d5e6f', photoId: 'p1' }) };

async function expect403(res: Response) {
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: 'viewer_read_only' });
}

describe('photo routes — viewer read-only guard', () => {
  beforeEach(() => {
    ensureUserMock.mockReset();
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    assertNotViewerMock.mockReset();
  });

  it('POST /photos (attach) → 403 viewer_read_only, no DB', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect403(
      await attachPost(jsonReq({ r2Key: 'uploads/u1/x.jpg' }), listingCtx),
    );
  });

  it('PATCH /photos/[photoId] → 403 viewer_read_only, no DB', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect403(await photoPatch(jsonReq({ isPublic: false }), photoCtx));
  });

  it('DELETE /photos/[photoId] → 403 viewer_read_only, no DB', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect403(
      await photoDelete(new Request('http://x', { method: 'DELETE' }), photoCtx),
    );
  });

  it('PATCH /photos/reorder → 403 viewer_read_only, no DB', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect403(
      await reorderPatch(jsonReq({ photoIds: ['p1'] }), listingCtx),
    );
  });

  it('POST /photos/classify → 403 viewer_read_only, no paid AI, no DB', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect403(
      await classifyPost(new Request('http://x', { method: 'POST' }), listingCtx),
    );
  });

  it('a non-viewer is NOT blocked (guard resolves, proceeds to DB)', async () => {
    // The guard no-ops for a non-viewer, so execution advances to the DB proxy
    // which throws — proving we got PAST the 403 short-circuit.
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    await expect(
      photoPatch(jsonReq({ isPublic: false }), photoCtx),
    ).rejects.toThrow('db must not be touched');
  });
});
