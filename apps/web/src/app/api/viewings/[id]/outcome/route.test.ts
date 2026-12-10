import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ensure-user', () => {
  class UnauthenticatedError extends Error {}
  return { ensureUser: vi.fn(), UnauthenticatedError };
});

const { assertNotViewerMock, ViewerReadOnlyError } = vi.hoisted(() => {
  class ViewerReadOnlyError extends Error {}
  return { assertNotViewerMock: vi.fn(), ViewerReadOnlyError };
});
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...a: unknown[]) => assertNotViewerMock(...a),
  ViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
}));

const { recordMock, resolveScopeMock } = vi.hoisted(() => ({
  recordMock: vi.fn(),
  resolveScopeMock: vi.fn(),
}));
vi.mock('@reeltor/scheduling', () => ({
  recordViewingOutcome: (...a: unknown[]) => recordMock(...a),
  statusForOutcome: (outcome: string) =>
    outcome === 'cancelled_onsite' ? 'cancelled' : 'completed',
}));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return { ...actual, resolveWorkspaceScope: (...a: unknown[]) => resolveScopeMock(...a) };
});

import { POST } from './route';

function req(body: unknown) {
  return new Request('http://x/api/viewings/v1/outcome', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ id: 'v1' }) };

describe('POST /api/viewings/[id]/outcome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' } });
    resolveScopeMock.mockResolvedValue({ kind: 'personal', userId: 'u1' });
  });

  it('records an attended outcome and echoes the new status', async () => {
    recordMock.mockResolvedValue({ ok: true, viewingId: 'v1', outcome: 'attended' });
    const res = await POST(req({ outcome: 'attended' }), ctx);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, status: 'completed', outcome: 'attended' });
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({ viewingId: 'v1', outcome: 'attended', source: 'agent_web' }),
    );
  });

  it('rejects an unknown outcome', async () => {
    const res = await POST(req({ outcome: 'maybe' }), ctx);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ ok: false, error: 'invalid_outcome' });
  });

  it("404s when the viewing is not the actor's or already decided", async () => {
    recordMock.mockResolvedValue(null);
    const res = await POST(req({ outcome: 'no_show' }), ctx);
    expect(res.status).toBe(404);
  });

  it('refuses a read-only team viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError('viewer'));
    const res = await POST(req({ outcome: 'attended' }), ctx);
    expect(res.status).toBe(403);
  });
});
