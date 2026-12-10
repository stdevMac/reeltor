import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearKapsoWebhookSecretMock = vi.hoisted(() => vi.fn());
const markWaDisconnectedMock = vi.hoisted(() => vi.fn());

vi.mock('@reeltor/db', () => ({
  db: {},
  whatsappSessions: { userId: 'user_id' },
  clearKapsoWebhookSecret: clearKapsoWebhookSecretMock,
  markWaDisconnected: markWaDisconnectedMock,
}));

import { releaseHeldWhatsappSeat, type WaSeatReleaseDeps } from './wa-release';

const USER = 'user-1';
const REASON = 'team_membership_ended';

function session(userId: string) {
  return {
    userId,
    phoneNumberId: `pn_${userId}`,
    kapsoCustomerId: `kapso_${userId}`,
    displayPhoneNumber: '+5491112345678',
    webhookSecretEncrypted: 'encrypted-secret',
    workJid: '5491112345678@s.whatsapp.net',
    lastDisconnectReason: null,
  } as never;
}

let connected: Set<string>;
let published: string[];
let revoked: string[];

function deps(overrides: Partial<WaSeatReleaseDeps> = {}): WaSeatReleaseDeps {
  return {
    loadSession: async (userId) =>
      connected.has(userId) ? session(userId) : null,
    revokeKapsoWebhooks: async (userId) => {
      revoked.push(userId);
    },
    publishDisconnect: async (userId) => {
      published.push(userId);
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  connected = new Set([USER]);
  published = [];
  revoked = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearKapsoWebhookSecretMock.mockResolvedValue(undefined);
  markWaDisconnectedMock.mockResolvedValue(undefined);
});

describe('releaseHeldWhatsappSeat', () => {
  it('returns false without touching DB or messaging when no session exists', async () => {
    connected.clear();
    const released = await releaseHeldWhatsappSeat(USER, REASON, deps());
    expect(released).toBe(false);
    expect(revoked).toEqual([]);
    expect(clearKapsoWebhookSecretMock).not.toHaveBeenCalled();
    expect(markWaDisconnectedMock).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it('revokes webhooks, clears secret, marks disconnected, and publishes disconnect', async () => {
    const released = await releaseHeldWhatsappSeat(USER, REASON, deps());
    expect(released).toBe(true);
    expect(revoked).toEqual([USER]);
    expect(clearKapsoWebhookSecretMock).toHaveBeenCalledWith(USER);
    expect(markWaDisconnectedMock).toHaveBeenCalledWith(USER, REASON);
    expect(published).toEqual([USER]);
  });

  it('still clears DB state and publishes disconnect when webhook revoke fails', async () => {
    const released = await releaseHeldWhatsappSeat(
      USER,
      REASON,
      deps({
        revokeKapsoWebhooks: async () => {
          throw new Error('kapso 502');
        },
      }),
    );
    expect(released).toBe(true);
    expect(clearKapsoWebhookSecretMock).toHaveBeenCalledWith(USER);
    expect(markWaDisconnectedMock).toHaveBeenCalledWith(USER, REASON);
    expect(published).toEqual([USER]);
  });
});
