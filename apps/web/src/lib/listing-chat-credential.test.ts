import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { env } from '@/env';
import {
  CHAT_CREDENTIAL_COOKIE,
  CHAT_CREDENTIAL_TTL_S,
  issueChatCredential,
  readChatCredentialCookie,
  verifyChatCredential,
} from './listing-chat-credential';

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION = '22222222-2222-4222-8222-222222222222';
const LISTING = '33333333-3333-4333-8333-333333333333';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const NOW = 1_772_000_000_000;

function forge(sessionId: string, listingId: string, expMs: number): string {
  const payload = `v1.${sessionId}.${listingId}.${expMs}`;
  const sig = createHmac('sha256', env.AUTH_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

describe('listing chat credential', () => {
  it('round-trips a freshly issued credential', () => {
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    expect(verifyChatCredential(cred, SESSION, LISTING, NOW)).toBe(true);
  });

  it('stays valid for the whole TTL and dies one ms past it', () => {
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    const lastGoodMs = NOW + CHAT_CREDENTIAL_TTL_S * 1000 - 1;
    expect(verifyChatCredential(cred, SESSION, LISTING, lastGoodMs)).toBe(true);
    expect(verifyChatCredential(cred, SESSION, LISTING, lastGoodMs + 1)).toBe(false);
  });

  it('is bound to the session — a rotated sessionId forces a new solve', () => {
    // This is the anti-abuse property. Rotating sessionId is how an attacker
    // resets the per-session AI reply budget; it must also invalidate the
    // credential, so one CAPTCHA solve never buys more than one budget.
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    expect(verifyChatCredential(cred, OTHER_SESSION, LISTING, NOW)).toBe(false);
  });

  it('is bound to the listing', () => {
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    expect(verifyChatCredential(cred, SESSION, OTHER_LISTING, NOW)).toBe(false);
  });

  it('rejects a tampered signature', () => {
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    const flipped = cred.slice(0, -1) + (cred.endsWith('a') ? 'b' : 'a');
    expect(verifyChatCredential(flipped, SESSION, LISTING, NOW)).toBe(false);
  });

  it('rejects an unsigned credential that merely looks well-formed', () => {
    const expMs = NOW + 60_000;
    expect(
      verifyChatCredential(`v1.${SESSION}.${LISTING}.${expMs}.deadbeef`, SESSION, LISTING, NOW),
    ).toBe(false);
  });

  it('rejects a validly signed credential whose expiry is beyond one TTL', () => {
    // Signed by us, so the HMAC passes — but no honest mint could have produced
    // this exp, which bounds replay if the secret ever leaks and is rotated.
    const cred = forge(SESSION, LISTING, NOW + CHAT_CREDENTIAL_TTL_S * 1000 + 1);
    expect(verifyChatCredential(cred, SESSION, LISTING, NOW)).toBe(false);
  });

  it('rejects malformed, empty and missing values', () => {
    expect(verifyChatCredential(undefined, SESSION, LISTING, NOW)).toBe(false);
    expect(verifyChatCredential(null, SESSION, LISTING, NOW)).toBe(false);
    expect(verifyChatCredential('', SESSION, LISTING, NOW)).toBe(false);
    expect(verifyChatCredential('garbage', SESSION, LISTING, NOW)).toBe(false);
    expect(verifyChatCredential(`v1.${SESSION}.${LISTING}.notanumber.x`, SESSION, LISTING, NOW)).toBe(
      false,
    );
  });
});

describe('readChatCredentialCookie', () => {
  it('finds the credential among other cookies', () => {
    const cred = issueChatCredential(SESSION, LISTING, NOW);
    expect(readChatCredentialCookie(`a=1; ${CHAT_CREDENTIAL_COOKIE}=${cred}; b=2`)).toBe(cred);
  });

  it('returns undefined when absent, empty or headerless', () => {
    expect(readChatCredentialCookie(null)).toBeUndefined();
    expect(readChatCredentialCookie('')).toBeUndefined();
    expect(readChatCredentialCookie('a=1; b=2')).toBeUndefined();
    expect(readChatCredentialCookie(`${CHAT_CREDENTIAL_COOKIE}=`)).toBeUndefined();
  });

  it('does not match a cookie whose name merely ends with the credential name', () => {
    expect(readChatCredentialCookie(`x_${CHAT_CREDENTIAL_COOKIE}=nope`)).toBeUndefined();
  });
});
