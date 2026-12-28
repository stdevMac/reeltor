import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInsertOutbox, mockViewingRowLock, listing } = vi.hoisted(() => ({
  mockInsertOutbox: vi.fn(),
  mockViewingRowLock: vi.fn(),
  listing: { current: {} as Record<string, unknown> },
}));

vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  const rowFor = (table: any) => {
    if (table === actual.users) return [{ locale: 'en' }];
    if (table === actual.conversations) return [{ buyerLocale: 'es-AR' }];
    if (table === actual.agentProfile) return [{ timezone: 'UTC', personalE164: '+5491122223333', displayName: 'Carla' }];
    if (table === actual.listings) return [listing.current];
    return [
      {
        id: 'v1',
        status: 'confirmed',
        userId: 'u1',
        buyerJid: 'j',
        buyerName: 'Ana',
        conversationId: 'c',
        listingId: 'l',
        startAt: new Date('2026-06-08T17:00:00Z'),
      },
    ];
  };
  const tx = {
    select: () => ({
      from: (table: any) => ({
        where: () => ({
          for: (mode: string) => {
            mockViewingRowLock(mode);
            return { limit: () => rowFor(table) };
          },
          limit: () => rowFor(table),
        }),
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
  publishViewingNotification: vi.fn(),
}));

import { runViewingReminder } from '../src/viewing-reminder.js';

/** Two hours before the fixture viewing. */
const NOW = new Date('2026-06-08T15:00:00Z');

describe('runViewingReminder', () => {
  beforeEach(() => {
    mockInsertOutbox.mockReset().mockResolvedValue(undefined);
    mockViewingRowLock.mockReset();
    listing.current = { addressPublicPart: 'Palermo 1200' };
  });

  it('persists a buyer reminder intent instead of publishing Pub/Sub', async () => {
    await expect(runViewingReminder({ viewingId: 'v1', now: NOW })).resolves.toBe(true);
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        dedupeKey: 'viewing-reminder-delivery_v1',
      }),
    );
  });

  it('skips a viewing that already started while the worker was down', async () => {
    await expect(
      runViewingReminder({
        viewingId: 'v1',
        now: new Date('2026-06-08T17:00:00Z'),
      }),
    ).resolves.toBe(false);
    expect(mockInsertOutbox).not.toHaveBeenCalled();
  });

  it('locks the viewing before revalidating and creating the reminder intent', async () => {
    await runViewingReminder({ viewingId: 'v1', now: NOW });
    expect(mockViewingRowLock).toHaveBeenCalledWith('update');
  });

  it('threads the agent and buyer locales into the durable payload', async () => {
    await runViewingReminder({ viewingId: 'v1', now: NOW });
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: {
          notification: expect.objectContaining({
            kind: 'buyer_reminder',
            locale: 'en',
            buyerLocale: 'es-AR',
          }),
        },
      }),
    );
  });

  it('resolves the listing label so the buyer message names the property', async () => {
    await runViewingReminder({ viewingId: 'v1', now: NOW });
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

  it('names a property without a public address the way its page does', async () => {
    listing.current = {
      addressPublicPart: null,
      addressFull: 'Honduras 4000',
      neighborhood: 'Palermo',
      propertyType: 'departamento',
      fieldVisibility: {},
    };
    await runViewingReminder({ viewingId: 'v1', now: NOW });
    const labels = mockInsertOutbox.mock.calls.map(([, row]) => row.payload.notification.listingLabel);
    expect(labels[0]).toContain('Palermo');
    expect(labels[0]).not.toContain('Honduras');
    expect(labels[1]).toBe('Honduras 4000');
  });

  it('does not acknowledge the reminder when intent persistence fails', async () => {
    mockInsertOutbox.mockRejectedValueOnce(new Error('postgres unavailable'));
    await expect(runViewingReminder({ viewingId: 'v1', now: NOW })).rejects.toThrow(
      'postgres unavailable',
    );
  });
});

  it('also persists an agent-facing reminder on its own dedupe key', async () => {
    await runViewingReminder({ viewingId: 'v1', now: NOW });
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: 'viewing-notification',
        dedupeKey: 'viewing-agent-reminder_v1',
        payload: {
          notification: expect.objectContaining({
            kind: 'agent_reminder',
            userId: 'u1',
            listingLabel: 'Palermo 1200',
          }),
        },
      }),
    );
  });
