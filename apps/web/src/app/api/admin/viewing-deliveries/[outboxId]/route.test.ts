import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class TokenLost extends Error {}
  class Conflict extends Error {}
  return {
    adminGuard: vi.fn(),
    recordAdminAction: vi.fn(),
    getStatus: vi.fn(),
    reconcile: vi.fn(),
    TokenLost,
    Conflict,
  };
});

vi.mock('@/lib/admin', () => ({ adminGuard: mocks.adminGuard }));
vi.mock('@reeltor/db', () => ({
  recordAdminAction: mocks.recordAdminAction,
  getViewingAgentDeliveryStatus: mocks.getStatus,
  reconcileViewingAgentDelivery: mocks.reconcile,
  ViewingAgentDeliveryTokenLostError: mocks.TokenLost,
  ViewingAgentDeliveryConflictError: mocks.Conflict,
}));

import { POST } from './route';

const context = { params: Promise.resolve({ outboxId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminGuard.mockResolvedValue({
    actor: { id: 'admin-1', email: 'admin@example.com' },
  });
  mocks.recordAdminAction.mockResolvedValue(undefined);
  mocks.reconcile.mockResolvedValue('applied');
});

describe('viewing agent delivery reconciliation route', () => {
  it('denies non-operators before audit or reconciliation side effects', async () => {
    mocks.adminGuard.mockResolvedValueOnce({
      response: new Response(JSON.stringify({ error: 'forbidden' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    });

    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'f'.repeat(64),
        outcome: 'confirmed_not_sent',
        reason: 'Provider logs prove no request reached the provider.',
      }),
    }), context);

    expect(response.status).toBe(403);
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it('audits intent and successful settlement without exposing the claim token', async () => {
    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'a'.repeat(64),
        outcome: 'confirmed_not_sent',
        reason: 'Provider logs prove no request reached the provider.',
      }),
    }), context);

    expect(response.status).toBe(200);
    expect(mocks.recordAdminAction).toHaveBeenCalledTimes(1);
    expect(mocks.recordAdminAction).toHaveBeenNthCalledWith(1,
      expect.objectContaining({
        action: 'viewing_agent_delivery.reconcile.intent',
        metadata: expect.objectContaining({ outcome: 'confirmed_not_sent' }),
      }),
    );
    expect(JSON.stringify(mocks.recordAdminAction.mock.calls)).not.toContain(
      'claimToken',
    );
    expect(mocks.reconcile).toHaveBeenCalledWith(expect.objectContaining({
      completionAudit: {
        actorUserId: 'admin-1',
        actorEmail: 'admin@example.com',
        outcome: 'confirmed_not_sent',
      },
    }));
  });

  it('returns an idempotent success without duplicating the settled audit', async () => {
    mocks.reconcile.mockResolvedValueOnce('already_reconciled');
    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'b'.repeat(64),
        outcome: 'confirmed_sent',
        providerMessageId: 'wamid.confirmed',
        reason: 'Provider search returned the accepted message receipt.',
      }),
    }), context);
    expect(await response.json()).toEqual({ ok: true, idempotent: true });
    expect(mocks.recordAdminAction).toHaveBeenCalledTimes(1);
  });

  it('returns 409 for a fenced conflicting reconciliation', async () => {
    mocks.reconcile.mockRejectedValueOnce(new mocks.Conflict());
    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'c'.repeat(64),
        outcome: 'confirmed_not_sent',
        reason: 'Provider evidence conflicts with the durable claim.',
      }),
    }), context);
    expect(response.status).toBe(409);
    expect(mocks.recordAdminAction).toHaveBeenCalledTimes(1);
  });

  it('rejects whitespace-only operator evidence before auditing or mutation', async () => {
    const response = await POST(new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({
        leaseReference: 'd'.repeat(64),
        outcome: 'confirmed_sent',
        providerMessageId: '   ',
        reason: '              ',
      }),
    }), context);

    expect(response.status).toBe(400);
    expect(mocks.recordAdminAction).not.toHaveBeenCalled();
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });
});
