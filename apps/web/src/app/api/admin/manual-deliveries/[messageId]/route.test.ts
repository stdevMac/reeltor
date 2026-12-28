import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  adminGuard: vi.fn(),
  getStatus: vi.fn(),
  reconcile: vi.fn(),
  recordAdminAction: vi.fn(),
}));

vi.mock('@/lib/admin', () => ({ adminGuard: mocks.adminGuard }));
vi.mock('@/lib/manual-delivery-operator', () => ({
  getManualDeliveryOperatorStatus: mocks.getStatus,
  reconcileManualDeliveryOperator: mocks.reconcile,
  ManualDeliveryOperatorTokenLostError:
    class ManualDeliveryOperatorTokenLostError extends Error {},
}));
vi.mock('@reeltor/db', () => ({ recordAdminAction: mocks.recordAdminAction }));

import { GET, POST } from './route';

const ctx = { params: Promise.resolve({ messageId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f' }) };
const status = {
  state: 'delivery_unknown',
  messageId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
  leaseReference: 'b'.repeat(64),
  providerStarted: true,
  providerMessageId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.adminGuard.mockResolvedValue({
    actor: { id: 'admin-1', email: 'admin@example.com' },
  });
  mocks.getStatus.mockResolvedValue(status);
  mocks.reconcile.mockResolvedValue(undefined);
  mocks.recordAdminAction.mockResolvedValue(undefined);
});

describe('manual delivery operator reconciliation route', () => {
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

  it('requires evidence and records an audited exact acceptance', async () => {
    const body = {
      leaseReference: 'b'.repeat(64),
      outcome: 'confirmed_success',
      providerMessageId: 'wamid.operator-confirmed',
      reason: 'Kapso dashboard confirms this exact message was accepted.',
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
    expect(mocks.reconcile).toHaveBeenCalledWith({
      messageId: '4f0f5a52-6c1e-4b7a-9d53-0a1b2c3d4e5f',
      leaseReference: body.leaseReference,
      reason: body.reason,
      outcome: {
        status: 'accepted',
        providerMessageId: body.providerMessageId,
      },
    });
    expect(mocks.recordAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'manual_delivery.reconcile.intent',
        metadata: expect.objectContaining({ reason: body.reason }),
      }),
    );
    expect(JSON.stringify(mocks.recordAdminAction.mock.calls)).not.toContain(
      body.leaseReference,
    );
  });
});
