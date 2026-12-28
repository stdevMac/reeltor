import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminGuard: vi.fn(),
  getStatus: vi.fn(),
  getMarketingStatus: vi.fn(),
  reconcile: vi.fn(),
  reconcileMarketing: vi.fn(),
  recordAdminAction: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({ adminGuard: mocks.adminGuard }));
vi.mock('@reeltor/db', () => ({
  getWorkspaceMutationStatus: mocks.getStatus,
  getMarketingGenerationOperatorStatus: mocks.getMarketingStatus,
  reconcileWorkspaceMutation: mocks.reconcile,
  reconcileMarketingGenerationOperator: mocks.reconcileMarketing,
  recordAdminAction: mocks.recordAdminAction,
  WorkspaceMutationLeaseLostError: class WorkspaceMutationLeaseLostError extends Error {},
  MarketingGenerationReconciliationLostError: class MarketingGenerationReconciliationLostError extends Error {},
  MarketingGenerationReconciliationConflictError: class MarketingGenerationReconciliationConflictError extends Error {},
}));
vi.mock('@/lib/provider-mutation', () => ({
  persistKapsoConnection: vi.fn(),
  persistKapsoCustomer: vi.fn(),
  persistKapsoDisconnect: vi.fn(),
}));

import { GET, POST } from './route';

const ctx = { params: Promise.resolve({ userId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }) };
const status = {
  state: 'active',
  phase: 'resolution_required',
  kind: 'kapso_connect',
  operationKey: 'kapso-connect:safe-reference',
  authorityEpoch: '4',
  leaseReference: 'a'.repeat(64),
  scope: { kind: 'personal' },
  leaseExpiresAt: new Date(),
  startedAt: new Date(),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminGuard.mockResolvedValue({
    actor: { id: 'admin-1', email: 'admin@example.com' },
  });
  mocks.getStatus.mockResolvedValue(status);
  mocks.getMarketingStatus.mockResolvedValue({ state: 'idle', generations: [] });
  mocks.reconcile.mockResolvedValue({ status: 'applied', result: undefined });
  mocks.reconcileMarketing.mockResolvedValue({ status: 'reconciled' });
  mocks.recordAdminAction.mockResolvedValue(undefined);
});

describe('workspace mutation operator reconciliation', () => {
  it('hides status and reconciliation from non-operators', async () => {
    mocks.adminGuard.mockResolvedValue({ response: new Response(null, { status: 404 }) });
    expect((await GET(new Request('https://x'), ctx)).status).toBe(404);
    const res = await POST(new Request('https://x', {
      method: 'POST', body: JSON.stringify({}),
    }), ctx);
    expect(res.status).toBe(404);
    expect(mocks.getStatus).not.toHaveBeenCalled();
    expect(mocks.getMarketingStatus).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.reconcileMarketing).not.toHaveBeenCalled();
  });

  it('returns only the core redacted status to an operator', async () => {
    const res = await GET(new Request('https://x'), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.leaseReference).toBe('a'.repeat(64));
    expect(body.marketingGeneration).toEqual({ state: 'idle', generations: [] });
    expect(JSON.stringify(body)).not.toContain('leaseToken');
  });

  it('reconciles a redacted marketing generation receipt idempotently', async () => {
    const generationReference = 'b'.repeat(64);
    const leaseReference = 'c'.repeat(64);
    mocks.reconcileMarketing.mockResolvedValueOnce({ status: 'already_reconciled' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        generationReference,
        authorityEpoch: '7',
        leaseReference,
        outcome: 'confirmed_failure',
        reason: 'Provider dashboard confirms no marketing result was retained.',
      }),
    }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyReconciled: true });
    expect(mocks.reconcileMarketing).toHaveBeenCalledWith({
      userId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      generationReference,
      authorityEpoch: '7',
      leaseReference,
      outcome: 'confirmed_failure',
      reason: 'Provider dashboard confirms no marketing result was retained.',
      actor: { userId: 'admin-1', email: 'admin@example.com' },
    });
    expect(mocks.getStatus).not.toHaveBeenCalled();
    const audit = JSON.stringify(mocks.recordAdminAction.mock.calls);
    expect(audit).not.toContain(generationReference);
    expect(audit).not.toContain(leaseReference);
  });

  it('supports fail-closed reconciliation of a legacy marketing row', async () => {
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        generationReference: 'd'.repeat(64),
        authorityEpoch: null,
        leaseReference: null,
        outcome: 'confirmed_success',
        reason: 'Legacy provider evidence was reviewed and recorded by operations.',
      }),
    }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.reconcileMarketing).toHaveBeenCalledWith(expect.objectContaining({
      authorityEpoch: null,
      leaseReference: null,
      outcome: 'confirmed_success',
    }));
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it('maps stale and conflicting marketing evidence to bounded conflicts', async () => {
    const dbModule = await import('@reeltor/db');
    const request = () => new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        generationReference: 'e'.repeat(64),
        authorityEpoch: '9',
        leaseReference: 'f'.repeat(64),
        outcome: 'confirmed_failure',
        reason: 'Provider evidence does not match the currently durable generation.',
      }),
    });
    mocks.reconcileMarketing.mockRejectedValueOnce(
      new dbModule.MarketingGenerationReconciliationLostError(),
    );
    const stale = await POST(request(), ctx);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: 'stale_reconciliation' });

    mocks.reconcileMarketing.mockRejectedValueOnce(
      new dbModule.MarketingGenerationReconciliationConflictError(),
    );
    const conflict = await POST(request(), ctx);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'reconciliation_conflict' });
  });

  it('records bounded intent and reconciles the exact failure reference', async () => {
    const body = {
      authorityEpoch: '4',
      leaseReference: 'a'.repeat(64),
      outcome: 'confirmed_failure',
      reason: 'Provider dashboard confirms no session exists.',
    };
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'workspace_mutation.reconcile.intent',
      metadata: expect.not.objectContaining({ leaseReference: expect.anything() }),
    }));
    expect(mocks.reconcile).toHaveBeenCalledWith({
      userId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      ...body,
      completionAudit: {
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
        kind: 'kapso_connect',
      },
    });
  });

  it('allows successful kapso_disconnect reconciliation and passes domain persistence callback', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'kapso_disconnect' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_success',
        reason: 'Provider confirms the WhatsApp disconnect completed.',
      }),
    }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'confirmed_success',
        completionAudit: expect.objectContaining({
          actorUserId: 'admin-1',
          actorEmail: 'admin@example.com',
          kind: 'kapso_disconnect',
        }),
      }),
      expect.any(Function),
    );
  });

  it('rejects removed stripe_checkout reconciliation kind with 409', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'stripe_checkout' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_failure',
        reason: 'Legacy billing kind is no longer supported in open-source.',
      }),
    }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'unsupported_reconciliation_kind' });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
  });

  it('rejects successful reconciliation for an unsupported mutation kind', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'future_provider_call' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_success',
        reason: 'The provider dashboard reports a successful operation.',
      }),
    }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'unsupported_reconciliation_kind' });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
  });

  it('rejects confirmed_failure for domain-owned ops_assistant_request before fence or audit side effects', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'ops_assistant_request' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_failure',
        reason: 'Provider dashboard shows the assistant request failed.',
      }),
    }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'unsupported_reconciliation_kind' });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
  });

  it('rejects confirmed_success for domain-owned ops_assistant_request before fence or audit side effects', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'ops_assistant_request' });
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_success',
        reason: 'Provider dashboard shows the assistant request succeeded.',
      }),
    }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'unsupported_reconciliation_kind' });
    expect(mocks.reconcile).not.toHaveBeenCalled();
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
  });

  it('still reconciles confirmed_failure for supported generic provider kinds', async () => {
    mocks.getStatus.mockResolvedValueOnce({ ...status, kind: 'kapso_disconnect' });
    const body = {
      authorityEpoch: '4',
      leaseReference: 'a'.repeat(64),
      outcome: 'confirmed_failure' as const,
      reason: 'Kapso dashboard confirms the disconnect never completed.',
    };
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.reconcile).toHaveBeenCalledWith({
      userId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      ...body,
      completionAudit: {
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
        kind: 'kapso_disconnect',
      },
    });
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(expect.objectContaining({
      action: 'workspace_mutation.reconcile.intent',
      metadata: expect.objectContaining({ kind: 'kapso_disconnect' }),
    }));
  });

  it('rejects short reasons before status or reconciliation', async () => {
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4', leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_failure', reason: 'yes',
      }),
    }), ctx);
    expect(res.status).toBe(400);
    expect(mocks.getStatus).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it.each(['confirmed_failure', 'confirmed_success'] as const)(
    'rejects %s for a domain-owned ops request before audit or fence changes',
    async (outcome) => {
      mocks.getStatus.mockResolvedValueOnce({
        ...status,
        kind: 'ops_assistant_request',
      });

      const res = await POST(new Request('https://x', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          authorityEpoch: '4',
          leaseReference: 'a'.repeat(64),
          outcome,
          reason: 'Provider dashboard confirms the assistant request outcome.',
        }),
      }), ctx);

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'unsupported_reconciliation_kind' });
      expect(mocks.reconcile).not.toHaveBeenCalled();
      expect(mocks.recordAdminAction).not.toHaveBeenCalled();
    },
  );

  it('co-commits completion audit through reconciliation and omits a post-commit write', async () => {
    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_failure',
        reason: 'Provider dashboard confirms no session exists.',
      }),
    }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyReconciled: false });
    expect(mocks.recordAdminAction.mock.calls.map((call) => call[0].action)).toEqual([
      'workspace_mutation.reconcile.intent',
    ]);
  });

  it('returns an idempotent receipt for an exact completed reconciliation retry', async () => {
    mocks.getStatus.mockResolvedValueOnce({ state: 'idle', authorityEpoch: '4' });
    mocks.reconcile.mockResolvedValueOnce({
      status: 'already_reconciled',
      result: undefined,
    });

    const res = await POST(new Request('https://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        authorityEpoch: '4',
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_failure',
        reason: 'Provider dashboard confirms no session exists.',
      }),
    }), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, alreadyReconciled: true });
    expect(mocks.reconcile).toHaveBeenCalledWith(expect.objectContaining({
      completionAudit: expect.objectContaining({ actorEmail: 'admin@example.com' }),
    }));
  });
});
