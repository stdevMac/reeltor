import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  class MockViewerReadOnlyError extends Error {}
  return {
    MockViewerReadOnlyError,
    markWaDisconnected: vi.fn(async () => {}),
    clearKapsoWebhookSecret: vi.fn(async () => {}),
    publishCommand: vi.fn(async () => {}),
    assertNotViewer: vi.fn(async () => ({ user: { id: 'user-1' }, org: null })),
  };
});

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'user-1' }),
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

vi.mock('@/lib/org-context', () => ({
  assertNotViewer: h.assertNotViewer,
  ViewerReadOnlyError: h.MockViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
}));

vi.mock('@/lib/wa-control', () => ({
  waPublisher: { publishCommand: h.publishCommand },
}));

vi.mock('@reeltor/db', () => ({
  markWaDisconnected: h.markWaDisconnected,
  clearKapsoWebhookSecret: h.clearKapsoWebhookSecret,
  OrgError: class OrgError extends Error {
    code = 'ORG_ERROR';
  },
  InvitationError: class InvitationError extends Error {
    code = 'INVITATION_ERROR';
  },
  isOrgNameErrorCode: () => false,
  db: {
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  users: { email: 'email' },
}));

describe('POST /api/whatsapp/disconnect', () => {
  beforeEach(() => {
    h.markWaDisconnected.mockClear();
    h.clearKapsoWebhookSecret.mockClear();
    h.publishCommand.mockClear();
    h.assertNotViewer.mockReset();
    h.assertNotViewer.mockResolvedValue({ user: { id: 'user-1' }, org: null });
  });

  it('clears stored webhook secrets, marks disconnected in DB, and signals the worker', async () => {
    const { POST } = await import('@/app/api/whatsapp/disconnect/route');
    const res = await POST(
      new Request('https://app.test/api/whatsapp/disconnect', { method: 'POST' }),
    );
    expect(h.clearKapsoWebhookSecret).toHaveBeenCalledWith('user-1');
    expect(h.markWaDisconnected).toHaveBeenCalledWith('user-1', 'manual_disconnect');
    expect(h.publishCommand).toHaveBeenCalledWith('user-1', { kind: 'disconnect' });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
  });

  it('rejects read-only team viewers with 403 without disconnecting', async () => {
    h.assertNotViewer.mockRejectedValueOnce(new h.MockViewerReadOnlyError('read-only'));
    const { POST } = await import('@/app/api/whatsapp/disconnect/route');
    const res = await POST(
      new Request('https://app.test/api/whatsapp/disconnect', { method: 'POST' }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(h.clearKapsoWebhookSecret).not.toHaveBeenCalled();
    expect(h.markWaDisconnected).not.toHaveBeenCalled();
    expect(h.publishCommand).not.toHaveBeenCalled();
  });
});
