import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  signUnsubscribeToken,
  verifyUnsubscribeToken,
  unsubscribeUrl,
} from '../src/email-unsubscribe';

// The HMAC key is process.env.AUTH_SECRET (with a constant dev fallback). Pin
// it for deterministic signatures, and restore it so we don't leak state into
// sibling test files in the same (singleFork) worker.
const PRIOR_SECRET = process.env.AUTH_SECRET;

describe('email-unsubscribe token', () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = 'unit-test-secret-aaaa';
  });
  afterEach(() => {
    if (PRIOR_SECRET === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = PRIOR_SECRET;
  });

  it('round-trips userId + locale through sign → verify', () => {
    const token = signUnsubscribeToken({ userId: 'user-123', locale: 'es-AR' });
    const payload = verifyUnsubscribeToken(token);
    expect(payload).toEqual({ userId: 'user-123', locale: 'es-AR' });
  });

  it('round-trips a userId with no locale', () => {
    const token = signUnsubscribeToken({ userId: 'user-xyz' });
    expect(verifyUnsubscribeToken(token)).toEqual({ userId: 'user-xyz' });
  });

  it('drops an unknown locale rather than carrying it through', () => {
    const token = signUnsubscribeToken({
      userId: 'u1',
      // @ts-expect-error — deliberately invalid locale
      locale: 'fr-FR',
    });
    expect(verifyUnsubscribeToken(token)).toEqual({ userId: 'u1' });
  });

  it('rejects a token whose payload was tampered (signature no longer matches)', () => {
    const token = signUnsubscribeToken({ userId: 'victim', locale: 'en' });
    const [payloadB64, sig] = token.split('.');
    // Re-encode a DIFFERENT uid but keep the original (now-wrong) signature.
    const forgedPayload = Buffer.from(
      JSON.stringify({ v: 1, uid: 'attacker', loc: 'en' }),
      'utf8',
    )
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(payloadB64).not.toBe(forgedPayload);
    expect(verifyUnsubscribeToken(`${forgedPayload}.${sig}`)).toBeNull();
  });

  it('rejects a token signed with a DIFFERENT secret (foreign token)', () => {
    process.env.AUTH_SECRET = 'secret-A';
    const token = signUnsubscribeToken({ userId: 'u1', locale: 'en' });
    // A deployment with a different AUTH_SECRET must not honour the token.
    process.env.AUTH_SECRET = 'secret-B';
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it('rejects malformed tokens without throwing', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'no-dot',
      '.onlysig',
      'onlypayload.',
      'a.b.c.d',
      'not base64!!!.also!!!',
    ]) {
      expect(verifyUnsubscribeToken(bad as string)).toBeNull();
    }
  });

  it('builds an absolute one-click URL with the token in the query string', () => {
    const url = unsubscribeUrl('https://example.com/', {
      userId: 'u9',
      locale: 'pt-BR',
    });
    expect(url.startsWith('https://example.com/api/email/unsubscribe?token=')).toBe(
      true,
    );
    // The embedded token must verify back to the same payload.
    const token = decodeURIComponent(url.split('token=')[1]!);
    expect(verifyUnsubscribeToken(token)).toEqual({
      userId: 'u9',
      locale: 'pt-BR',
    });
    // No double slash from the trailing slash on appUrl.
    expect(url).not.toContain('app//api');
  });
});
