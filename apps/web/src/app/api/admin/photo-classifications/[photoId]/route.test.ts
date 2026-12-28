import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class Conflict extends Error {}
  return {
    adminGuard: vi.fn(),
    recordAdminAction: vi.fn(),
    getStatus: vi.fn(),
    reconcile: vi.fn(),
    Conflict,
  };
});

vi.mock('@/lib/admin', () => ({ adminGuard: mocks.adminGuard }));
vi.mock('@reeltor/db', () => ({
  recordAdminAction: mocks.recordAdminAction,
  getPhotoClassificationOperatorStatus: mocks.getStatus,
  reconcilePhotoClassificationOperator: mocks.reconcile,
  PhotoClassificationReconciliationConflictError: mocks.Conflict,
}));

import { GET, POST } from './route';

const context = { params: Promise.resolve({ photoId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminGuard.mockResolvedValue({
    actor: { id: 'admin-1', email: 'admin@example.com' },
  });
  mocks.recordAdminAction.mockResolvedValue(undefined);
  mocks.getStatus.mockResolvedValue({
    state: 'outcome_unknown',
    photoId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
    attemptReference: 'a'.repeat(64),
  });
  mocks.reconcile.mockResolvedValue('applied');
});

describe('photo classification reconciliation route', () => {
  it('returns only the redacted operator status', async () => {
    const response = await GET(new Request('http://x'), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      state: 'outcome_unknown',
      photoId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      attemptReference: 'a'.repeat(64),
    });
  });

  it('audits and applies an exact accepted result without replay', async () => {
    const response = await POST(
      new Request('http://x', {
        method: 'POST',
        body: JSON.stringify({
          attemptReference: 'a'.repeat(64),
          outcome: 'confirmed_success',
          roomTag: 'kitchen',
          reason: 'Provider evidence confirms the kitchen result.',
        }),
      }),
      context,
    );
    expect(await response.json()).toEqual({ ok: true, idempotent: false });
    expect(mocks.reconcile).toHaveBeenCalledWith({
      photoId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      attemptReference: 'a'.repeat(64),
      reason: 'Provider evidence confirms the kitchen result.',
      outcome: { status: 'accepted', roomTag: 'kitchen' },
      audit: {
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
      },
    });
    expect(mocks.recordAdminAction).toHaveBeenCalledTimes(1);
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'photo_classification.reconcile.intent',
        metadata: expect.objectContaining({
          attemptReference: 'a'.repeat(64),
        }),
      }),
    );
    expect(
      mocks.recordAdminAction.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.reconcile.mock.invocationCallOrder[0]!);
    expect(JSON.stringify(mocks.recordAdminAction.mock.calls)).not.toContain(
      'claimToken',
    );
  });

  it('denies non-operators before audit or reconciliation', async () => {
    mocks.adminGuard.mockResolvedValueOnce({
      response: new Response(null, { status: 403 }),
    });
    const response = await POST(
      new Request('http://x', {
        method: 'POST',
        body: JSON.stringify({
          attemptReference: 'a'.repeat(64),
          outcome: 'confirmed_not_completed',
          reason: 'Provider logs confirm no completion occurred.',
        }),
      }),
      context,
    );
    expect(response.status).toBe(403);
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it('fails closed on stale or conflicting evidence', async () => {
    mocks.reconcile.mockRejectedValueOnce(new mocks.Conflict());
    const response = await POST(
      new Request('http://x', {
        method: 'POST',
        body: JSON.stringify({
          attemptReference: 'b'.repeat(64),
          outcome: 'confirmed_not_completed',
          reason: 'Provider logs confirm no completion occurred.',
        }),
      }),
      context,
    );
    expect(response.status).toBe(409);
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'photo_classification.reconcile.intent',
        metadata: expect.objectContaining({
          attemptReference: 'b'.repeat(64),
        }),
      }),
    );
  });
});
