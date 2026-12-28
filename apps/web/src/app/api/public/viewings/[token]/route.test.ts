import { beforeEach, describe, expect, it, vi } from 'vitest';

const { cancelMock, insertOutboxMock, selectMock } = vi.hoisted(() => ({
  cancelMock: vi.fn(),
  insertOutboxMock: vi.fn(),
  selectMock: vi.fn(),
}));
vi.mock('@reeltor/scheduling', () => ({
  cancelViewingByBuyerToken: (...a: unknown[]) => cancelMock(...a),
}));

vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  const stubTx = () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () =>
            table === actual.users
              ? [{ locale: 'es-AR', email: 'agent@test.local' }]
              : [],
        }),
      }),
    }),
  });
  return {
    ...actual,
    db: {
      select: selectMock,
      transaction: (fn: (tx: unknown) => unknown) => fn(stubTx()),
    },
    insertOutbox: insertOutboxMock,
  };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  clientIpFromHeaders: vi.fn().mockReturnValue('1.1.1.1'),
}));

import { POST } from './route';

const ctx = { params: Promise.resolve({ token: 'b'.repeat(32) }) };
const body = (b: unknown) =>
  new Request('http://x', { method: 'POST', body: JSON.stringify(b) });

describe('POST /api/public/viewings/[token]', () => {
  beforeEach(() => vi.clearAllMocks());

  it('cancels the viewing and records the buyer as the reason', async () => {
    cancelMock.mockResolvedValue({ ok: true, viewingId: 'v1' });
    const res = await POST(body({ action: 'cancel' }), ctx);
    expect(res.status).toBe(200);
    expect(cancelMock).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'b'.repeat(32) }),
    );
  });

  it('enqueues calendar-event-sync so a buyer cancel clears the ICS event', async () => {
    cancelMock.mockImplementation(async (args: { onCancelled?: (v: unknown, e: unknown) => Promise<void> }) => {
      await args.onCancelled?.(
        {
          id: 'v1',
          userId: 'u1',
          listingId: null,
          conversationId: null,
          buyerJid: '54911@s.whatsapp.net',
          startAt: new Date('2026-08-20T15:00:00Z'),
          endAt: new Date('2026-08-20T15:30:00Z'),
        },
        {},
      );
      return { ok: true, viewingId: 'v1' };
    });
    const res = await POST(body({ action: 'cancel' }), ctx);
    expect(res.status).toBe(200);
    expect(insertOutboxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'calendar-event-sync',
        dedupeKey: 'calendar-event-sync_v1_cancelled',
        payload: { viewingId: 'v1' },
      }),
    );
    // Without WhatsApp this email is the agent's only warning.
    expect(insertOutboxMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        payload: expect.objectContaining({
          email: expect.objectContaining({
            to: 'agent@test.local',
            agentLocale: 'es-AR',
            buyerName: 'Un comprador',
            calendar: expect.objectContaining({ method: 'CANCEL' }),
          }),
          emailDelivery: {
            state: 'pending',
            idempotencyKey: 'viewing-cancel-ics_v1',
          },
        }),
      }),
    );
  });

  it('404s on a malformed token before any database work', async () => {
    const res = await POST(body({ action: 'cancel' }), {
      params: Promise.resolve({ token: 'nope' }),
    });
    expect(res.status).toBe(404);
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it('404s when the token no longer maps to a cancellable viewing', async () => {
    cancelMock.mockResolvedValue(null);
    const res = await POST(body({ action: 'cancel' }), ctx);
    expect(res.status).toBe(404);
  });

  it('rejects an unknown action', async () => {
    const res = await POST(body({ action: 'delete' }), ctx);
    expect(res.status).toBe(400);
  });
});
