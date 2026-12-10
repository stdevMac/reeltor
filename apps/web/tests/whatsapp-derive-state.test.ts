import { describe, it, expect, vi } from 'vitest';

vi.mock('@/auth', () => ({
  auth: vi.fn(() => Promise.resolve(null)),
}));

import { deriveState } from '@/app/[locale]/app/whatsapp/page';

const row = (o: Record<string, unknown>) => o as never;

describe('deriveState', () => {
  it('no_session when there is no row', () => {
    expect(deriveState(undefined)).toBe('no_session');
  });
  it('connected when paired', () => {
    expect(deriveState(row({ workJid: '54911@s', phoneNumberId: 'p1', lastConnectedAt: new Date(), lastDisconnectReason: null }))).toBe('connected');
  });
  it('stays no_session for partial identifiers that are not fully paired', () => {
    expect(deriveState(row({ phoneNumberId: 'p1', workJid: null, lastConnectedAt: null, lastDisconnectReason: null }))).toBe('no_session');
    expect(deriveState(row({ workJid: '54911@s', phoneNumberId: null, lastConnectedAt: null, lastDisconnectReason: null }))).toBe('no_session');
    expect(deriveState(row({ workJid: null, phoneNumberId: null, lastConnectedAt: new Date(), lastDisconnectReason: null }))).toBe('no_session');
  });
  it('disconnected after manual disconnect even though phoneNumberId is still set', () => {
    // This is the regression: identifiers are intentionally retained for
    // Reconnect, so a disconnect reason must win over them.
    expect(deriveState(row({ workJid: '54911@s', phoneNumberId: 'p1', lastConnectedAt: new Date(), lastDisconnectReason: 'manual_disconnect' }))).toBe('disconnected');
  });
});
