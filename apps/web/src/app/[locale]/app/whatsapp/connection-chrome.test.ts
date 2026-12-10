import { describe, expect, it } from 'vitest';
import { connectionStatusKey, showJustConnectedBanner } from './connection-chrome';

describe('connectionStatusKey', () => {
  it('uses the email-fallback status when Kapso is connected but numbers match', () => {
    expect(connectionStatusKey('connected', true)).toBe('stateSameNumberFallback');
  });

  it('keeps Connected when numbers are distinct', () => {
    expect(connectionStatusKey('connected', false)).toBe('stateConnected');
  });

  it('does not override disconnected or empty session', () => {
    expect(connectionStatusKey('disconnected', true)).toBe('stateDisconnected');
    expect(connectionStatusKey('no_session', true)).toBe('stateNoSession');
  });
});

describe('showJustConnectedBanner', () => {
  it('hides the green flash when numbers match', () => {
    expect(showJustConnectedBanner('1', 'connected', true)).toBe(false);
  });

  it('shows the green flash only for a distinct connected pair', () => {
    expect(showJustConnectedBanner('1', 'connected', false)).toBe(true);
    expect(showJustConnectedBanner('1', 'disconnected', false)).toBe(false);
    expect(showJustConnectedBanner(undefined, 'connected', false)).toBe(false);
  });
});
