import { beforeEach, describe, expect, it, vi } from 'vitest';

// The presign route mints an R2 PUT URL (org storage side-effect). A read-only
// viewer must be rejected with 403 viewer_read_only BEFORE the subscription
// gate and before presignUpload runs.

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const getAppAccessMock = vi.hoisted(() => vi.fn());
const presignUploadMock = vi.hoisted(() => vi.fn());
const issueWorkspaceUploadIntentMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);

vi.mock('@/lib/ensure-user', () => ({ ensureUser: ensureUserMock }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock('@/lib/team-access', () => ({ getAppAccess: getAppAccessMock }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@reeltor/storage-notify/r2', () => ({ presignUpload: presignUploadMock }));
vi.mock('@reeltor/db', () => ({
  issueWorkspaceUploadIntent: issueWorkspaceUploadIntentMock,
  WorkspaceMutationInProgressError: class WorkspaceMutationInProgressError extends Error {},
  WorkspaceUploadViewerError: class WorkspaceUploadViewerError extends Error {},
}));

import { POST } from './route';

function req(body: unknown): Request {
  return new Request('http://x/api/upload-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/upload-url — viewer read-only guard', () => {
  beforeEach(() => {
    ensureUserMock.mockReset();
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    assertNotViewerMock.mockReset();
    getAppAccessMock.mockReset();
    getAppAccessMock.mockResolvedValue({ hasAccess: true });
    presignUploadMock.mockReset();
    presignUploadMock.mockResolvedValue('https://r2.test/put');
    issueWorkspaceUploadIntentMock.mockReset();
    issueWorkspaceUploadIntentMock.mockResolvedValue({
      intentToken: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('returns 403 viewer_read_only and never presigns for a read-only viewer', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const res = await POST(
      req({ filename: 'x.jpg', contentType: 'image/jpeg', sizeBytes: 1024 }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(getAppAccessMock).not.toHaveBeenCalled();
    expect(presignUploadMock).not.toHaveBeenCalled();
  });

  it('mints a presigned URL for a non-viewer', async () => {
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    const res = await POST(
      req({ filename: 'x.jpg', contentType: 'image/jpeg', sizeBytes: 1024 }),
    );
    expect(res.status).toBe(200);
    expect(presignUploadMock).toHaveBeenCalledTimes(1);
  });
});
