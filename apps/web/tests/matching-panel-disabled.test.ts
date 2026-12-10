/**
 * Unit test for the disable-state predicate that gates the "Send first
 * message" button on the matching panel.
 *
 * Track 5 exit criterion: "the action is disabled with a tooltip linking
 * to /app/whatsapp" when the agent's whatsapp_sessions row is not in
 * "connected" state. That gate is a one-liner predicate (isWhatsappPaired)
 * shared between the server action and the page that renders the button —
 * unit testing it here keeps the contract explicit without needing JSDOM.
 */
import { describe, expect, it } from 'vitest';

process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor';
process.env.REDIS_URL ??= 'redis://localhost:6379';

import { isWhatsappPaired } from '../src/app/[locale]/app/listings/[id]/_pairing';

function row(
  patch: Partial<{
    id: string;
    userId: string;
    workJid: string | null;
    kapsoCustomerId: string | null;
    phoneNumberId: string | null;
    displayPhoneNumber: string | null;
    webhookSecretEncrypted: string | null;
    connectionType: string;
    lastConnectedAt: Date | null;
    lastDisconnectReason: string | null;
    createdAt: Date;
    updatedAt: Date;
  }> = {},
) {
  return {
    id: 'sess_id',
    userId: 'user_1',
    workJid: null,
    kapsoCustomerId: null,
    phoneNumberId: null,
    displayPhoneNumber: null,
    webhookSecretEncrypted: null,
    connectionType: 'coexistence',
    lastConnectedAt: null,
    lastDisconnectReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  } as Parameters<typeof isWhatsappPaired>[0];
}

describe('isWhatsappPaired (matching panel disable gate)', () => {
  it('returns false when the session row is missing', () => {
    expect(isWhatsappPaired(undefined)).toBe(false);
    expect(isWhatsappPaired(null)).toBe(false);
  });

  it('returns false when workJid is null (never paired or wiped)', () => {
    expect(isWhatsappPaired(row({ workJid: null }))).toBe(false);
  });

  it('returns false when workJid is set but lastDisconnectReason is non-null', () => {
    expect(
      isWhatsappPaired(
        row({
          workJid: 'abc@s.whatsapp.net',
          lastConnectedAt: new Date(Date.now() - 60_000),
          lastDisconnectReason: 'logged out remotely',
        }),
      ),
    ).toBe(false);
  });

  it('returns true when workJid is set and lastDisconnectReason is null', () => {
    expect(
      isWhatsappPaired(
        row({
          workJid: 'abc@s.whatsapp.net',
          lastConnectedAt: new Date(),
          lastDisconnectReason: null,
        }),
      ),
    ).toBe(true);
  });

  it('returns false when workJid is an empty string', () => {
    expect(
      isWhatsappPaired(row({ workJid: '', lastDisconnectReason: null })),
    ).toBe(false);
  });
});
