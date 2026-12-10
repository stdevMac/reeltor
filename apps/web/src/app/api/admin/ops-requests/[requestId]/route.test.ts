import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminGuard: vi.fn(),
  getStatus: vi.fn(),
  reconcileFailure: vi.fn(),
  reconcileSuccess: vi.fn(),
  recordAdminAction: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({ adminGuard: mocks.adminGuard }));
vi.mock('@/lib/assistant/ops-request-lifecycle', () => ({
  getOpsRequestOperatorStatus: mocks.getStatus,
  reconcileOpsRequestFailure: mocks.reconcileFailure,
  reconcileOpsRequestSuccess: mocks.reconcileSuccess,
  OpsRequestTokenLostError: class OpsRequestTokenLostError extends Error {},
}));
vi.mock('@reeltor/db', () => ({ recordAdminAction: mocks.recordAdminAction }));

import { GET, POST } from './route';

const ctx = { params: Promise.resolve({ requestId: 'request-1' }) };
const status = {
  state: 'resolution_required',
  requestId: 'request-1',
  userId: 'user-1',
  threadId: 'thread-1',
  assistantMessageId: 'assistant-1',
  leaseReference: 'a'.repeat(64),
  workspaceLeaseReference: 'b'.repeat(64),
  workspaceAuthorityEpoch: '7',
  errorCode: 'local_settlement_failed',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminGuard.mockResolvedValue({
    actor: { id: 'admin-1', email: 'admin@example.com' },
  });
  mocks.getStatus.mockResolvedValue(status);
  mocks.reconcileFailure.mockResolvedValue('applied');
  mocks.reconcileSuccess.mockResolvedValue('applied');
  mocks.recordAdminAction.mockResolvedValue(undefined);
});

describe('ops request operator reconciliation route', () => {
  it('hides status and mutations from non-admins', async () => {
    mocks.adminGuard.mockResolvedValue({
      response: new Response(null, { status: 404 }),
    });
    expect((await GET(new Request('https://x'), ctx)).status).toBe(404);
    expect(
      (
        await POST(
          new Request('https://x', { method: 'POST', body: '{}' }),
          ctx,
        )
      ).status,
    ).toBe(404);
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  it('records the actor and reason around exact success reconciliation', async () => {
    const body = {
      leaseReference: 'a'.repeat(64),
      outcome: 'confirmed_success',
      reason: 'Provider response was retained and verified by the operator.',
    };
    const response = await POST(
      new Request('https://x', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(mocks.reconcileSuccess).toHaveBeenCalledWith({
      requestId: 'request-1',
      leaseReference: body.leaseReference,
      reason: body.reason,
      completionAudit: {
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
      },
    });
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
        action: 'ops_request.reconcile.intent',
        metadata: expect.objectContaining({
          outcome: 'confirmed_success',
          reason: body.reason,
          leaseReference: status.leaseReference,
          workspaceLeaseReference: status.workspaceLeaseReference,
          workspaceAuthorityEpoch: status.workspaceAuthorityEpoch,
        }),
      }),
    );
    // Redacted refs are present; raw bearer tokens must never appear.
    const auditBlob = JSON.stringify(mocks.recordAdminAction.mock.calls);
    expect(auditBlob).toContain(status.leaseReference);
    expect(auditBlob).toContain(status.workspaceLeaseReference);
    expect(auditBlob).toContain(status.workspaceAuthorityEpoch);
    expect(auditBlob).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    expect(mocks.recordAdminAction.mock.calls.map((call) => call[0].action)).toEqual([
      'ops_request.reconcile.intent',
    ]);
  });

  it('returns an idempotent receipt when the exact terminal outcome is retried', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, state: 'failed' });
    mocks.reconcileFailure.mockResolvedValueOnce('already_reconciled');

    const response = await POST(
      new Request('https://x', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          leaseReference: 'a'.repeat(64),
          outcome: 'confirmed_failure',
          reason: 'Provider evidence confirms the request did not complete.',
        }),
      }),
      ctx,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, alreadyReconciled: true });
  });
});
