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
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
}));

const { approveMock, declineMock, cancelMock } = vi.hoisted(() => ({
  approveMock: vi.fn(),
  declineMock: vi.fn(),
  cancelMock: vi.fn(),
}));
vi.mock('@reeltor/scheduling', () => ({
  approveViewing: (...args: unknown[]) => approveMock(...args),
  declineViewing: (...args: unknown[]) => declineMock(...args),
  cancelViewing: (...args: unknown[]) => cancelMock(...args),
}));

const { insertOutboxMock, resolveScopeMock, lockTransitionMock } = vi.hoisted(
  () => ({
    insertOutboxMock: vi.fn(),
    resolveScopeMock: vi.fn(),
    lockTransitionMock: vi.fn(),
  }),
);
const ownedRow = vi.hoisted(() => ({
  status: 'pending',
  startAt: new Date(Date.now() + 3_600_000),
}));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  const rowFor = (table: unknown) => {
    if (table === actual.users) return [{ locale: 'en' }];
    if (table === actual.conversations) return [{ buyerLocale: 'es-AR' }];
    if (table === actual.listings)
      return [
        {
          addressPublicPart: '123 Main',
          neighborhood: 'Palermo',
          fieldVisibility: { addressPublicPart: 'private' },
          slug: 's',
        },
      ];
    if (table === actual.agentProfile) return [{ timezone: 'UTC' }];
    if (table === actual.schedulingSettings) return [{ reminderLeadMin: 60 }];
    return [ownedRow];
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({ limit: () => rowFor(table) }),
      }),
    }),
  };
  return {
    ...actual,
    db: { transaction: (fn: (executor: unknown) => unknown) => fn(tx) },
    insertOutbox: (...args: unknown[]) => insertOutboxMock(...args),
    lockWorkspaceTransition: (...args: unknown[]) =>
      lockTransitionMock(...args),
    resolveWorkspaceScope: (...args: unknown[]) => resolveScopeMock(...args),
  };
});

import {
  POST,
  __setAfterViewingDecisionLockForTests,
  __setBeforeViewingDecisionIntentForTests,
} from './route';
import { UnauthenticatedError } from '@/lib/ensure-user';

const ctx = { params: Promise.resolve({ id: 'v1' }) } as never;
const makeRequest = (action: string) =>
  new Request('http://x', {
    method: 'POST',
    body: JSON.stringify({ action }),
  });

function updated(startAt = new Date(Date.now() + 2 * 24 * 60 * 60_000)) {
  return {
    id: 'v1',
    userId: 'agent1',
    status: 'confirmed',
    startAt,
    buyerJid: 'buyer@s.whatsapp.net',
    conversationId: 'conversation-1',
    listingId: 'listing-1',
  };
}

describe('POST /api/viewings/:id', () => {
  beforeEach(() => {
    __setBeforeViewingDecisionIntentForTests(null);
    __setAfterViewingDecisionLockForTests(null);
    assertNotViewerMock
      .mockReset()
      .mockResolvedValue({ user: { id: 'agent1' } });
    resolveScopeMock.mockReset().mockResolvedValue({
      kind: 'personal',
      userId: 'agent1',
    });
    lockTransitionMock.mockReset().mockResolvedValue(undefined);
    insertOutboxMock.mockReset().mockResolvedValue(undefined);
    approveMock.mockReset().mockResolvedValue(updated());
    declineMock.mockReset();
    cancelMock.mockReset();
  });

  it('maps unauthenticated callers to 401', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new UnauthenticatedError());
    expect((await POST(makeRequest('approve'), ctx)).status).toBe(401);
  });

  it.each(['approve', 'decline', 'cancel'] as const)(
    'denies a Viewer %s before the transaction or transition',
    async (action) => {
      assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
      const result = await POST(makeRequest(action), ctx);
      expect(result.status).toBe(403);
      expect(lockTransitionMock).not.toHaveBeenCalled();
      expect(approveMock).not.toHaveBeenCalled();
      expect(insertOutboxMock).not.toHaveBeenCalled();
    },
  );

  it('commits decision, notification, and reminder intents in one transaction', async () => {
    const result = await POST(makeRequest('approve'), ctx);
    expect(result.status).toBe(200);
    expect(lockTransitionMock).toHaveBeenCalledOnce();
    expect(approveMock).toHaveBeenCalledWith(
      'v1',
      { kind: 'personal', userId: 'agent1' },
      expect.anything(),
    );
    expect(insertOutboxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        payload: {
          notification: expect.objectContaining({
            kind: 'buyer_decision',
            decision: 'confirmed',
            locale: 'en',
            buyerLocale: 'es-AR',
          }),
        },
      }),
    );
    expect(insertOutboxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-reminder',
        payload: expect.objectContaining({ viewingId: 'v1' }),
      }),
    );
  });

  it("links to the viewing page in the buyer's language", async () => {
    approveMock.mockResolvedValue({ ...updated(), buyerToken: 'token-1' });
    await POST(makeRequest('approve'), ctx);
    const { notification } = insertOutboxMock.mock.calls.find(
      ([, event]) => event.topic === 'viewing-notification',
    )![1].payload;
    expect(new URL(notification.manageUrl).pathname).toBe('/es-AR/vi/token-1');
  });

  it('sends the hidden address only with a confirmation', async () => {
    const label = () =>
      insertOutboxMock.mock.calls.find(
        ([, event]) => event.topic === 'viewing-notification',
      )![1].payload.notification.listingLabel;
    await POST(makeRequest('approve'), ctx);
    expect(label()).toBe('123 Main');
    insertOutboxMock.mockClear();
    declineMock.mockResolvedValueOnce({ ...updated(), status: 'declined' });
    await POST(makeRequest('decline'), ctx);
    expect(label()).toBe('Palermo');
  });

  it('says so when the time of the visit has passed', async () => {
    approveMock.mockResolvedValueOnce(null);
    const upcoming = ownedRow.startAt;
    ownedRow.startAt = new Date(Date.now() - 1000);
    const res = await POST(makeRequest('approve'), ctx);
    ownedRow.startAt = upcoming;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: 'viewing_passed' });
  });

  it('does not create a reminder intent inside the lead window', async () => {
    approveMock.mockResolvedValueOnce(
      updated(new Date(Date.now() + 30 * 60_000)),
    );
    expect((await POST(makeRequest('approve'), ctx)).status).toBe(200);
    expect(
      insertOutboxMock.mock.calls.some(
        ([, event]) =>
          (event as { topic?: string } | undefined)?.topic ===
          'viewing-reminder',
      ),
    ).toBe(false);
  });

  it('rejects invalid actions before taking the transition lock', async () => {
    expect((await POST(makeRequest('bad'), ctx)).status).toBe(400);
    expect(lockTransitionMock).not.toHaveBeenCalled();
  });
});
