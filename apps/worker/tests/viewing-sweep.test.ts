import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExpireHolds, mockInsertOutbox, owner } = vi.hoisted(() => ({
  owner: { locale: 'en' } as { locale: string; email?: string },
  mockExpireHolds: vi.fn(),
  mockInsertOutbox: vi.fn(),
}));

vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  const rowFor = (table: any) => {
    if (table === actual.users) return [owner];
    if (table === actual.conversations) return [{ buyerLocale: 'pt-BR' }];
    if (table === actual.listings) return [{ addressPublicPart: 'Palermo 1200' }];
    return [{ timezone: 'UTC' }];
  };
  const tx = {
    select: () => ({
      from: (table: any) => ({
        where: () => ({ limit: () => rowFor(table) }),
      }),
    }),
  };
  return {
    ...actual,
    db: {
      select: tx.select,
      transaction: (fn: (executor: unknown) => unknown) => fn(tx),
    },
    insertOutbox: mockInsertOutbox,
  };
});

vi.mock('@reeltor/scheduling', () => ({
  expireHolds: mockExpireHolds,
  publishViewingNotification: vi.fn(),
}));

import { runViewingSweep } from '../src/viewing-sweep.js';

function row(id: string) {
  return {
    id,
    userId: `u-${id}`,
    buyerJid: 'j',
    conversationId: 'c',
    listingId: 'l',
    startAt: new Date('2026-06-08T17:00:00Z'),
  };
}

describe('runViewingSweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertOutbox.mockResolvedValue(undefined);
  });

  it('expires and persists every buyer notification in one transaction', async () => {
    mockExpireHolds.mockResolvedValueOnce([row('v1'), row('v2')]);
    await expect(runViewingSweep({ now: new Date() })).resolves.toBe(2);
    expect(mockExpireHolds).toHaveBeenCalledWith(
      expect.any(Date),
      expect.anything(),
    );
    expect(mockInsertOutbox).toHaveBeenCalledTimes(4);
    expect(mockInsertOutbox).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        dedupeKey: 'viewing-decision_v1_expired',
      }),
    );
    expect(mockInsertOutbox).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        topic: 'calendar-event-sync',
        dedupeKey: 'calendar-event-sync_v1_expired',
        payload: { viewingId: 'v1' },
      }),
    );
  });

  it('threads agent and buyer locales into the expired notice', async () => {
    mockExpireHolds.mockResolvedValueOnce([row('v1')]);
    await runViewingSweep({ now: new Date() });
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: {
          notification: expect.objectContaining({
            decision: 'expired',
            locale: 'en',
            buyerLocale: 'pt-BR',
          }),
        },
      }),
    );
  });

  it('resolves the listing label on the expiry notice', async () => {
    mockExpireHolds.mockResolvedValueOnce([row('v1')]);
    await runViewingSweep({ now: new Date() });
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: {
          notification: expect.objectContaining({
            listingLabel: 'Palermo 1200',
          }),
        },
      }),
    );
  });

  it('rejects the transaction when any durable intent write fails', async () => {
    mockExpireHolds.mockResolvedValueOnce([row('v1'), row('v2')]);
    mockInsertOutbox.mockRejectedValueOnce(new Error('outbox unavailable'));
    await expect(runViewingSweep({ now: new Date() })).rejects.toThrow(
      'outbox unavailable',
    );
  });
});

describe('runViewingSweep expiry email', () => {
  it('uses the agent locale and a fallback buyer name', async () => {
    vi.clearAllMocks();
    mockInsertOutbox.mockResolvedValue(undefined);
    owner.locale = 'es-AR';
    owner.email = 'agente@example.com';
    try {
      mockExpireHolds.mockResolvedValueOnce([row('v1')]);
      await runViewingSweep({ now: new Date() });
    } finally {
      owner.locale = 'en';
      delete owner.email;
    }
    const email = mockInsertOutbox.mock.calls[0]![1].payload.email;
    expect(email.whenText).toMatch(/jun/);
    expect(email.whenText).toMatch(/5:00|17:00/);
    expect(email.whenText).not.toMatch(/Jun|Mon|2026-06-08T/);
    expect(email.buyerName).toBe('Un comprador');
  });
});
