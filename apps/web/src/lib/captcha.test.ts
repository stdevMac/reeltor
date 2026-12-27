import { solveChallenge } from 'altcha-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAltchaChallenge,
  getCaptchaClientConfig,
  resolveAltchaHmacKey,
  resolveCaptchaProvider,
  verifyCaptcha,
} from './captcha';
import { setSetting } from '@reeltor/db';
import { getInstanceConfig } from './instance-config';
import { __resetLocalReplayClaimsForTests } from './rate-limit';
import { GET as getChallenge } from '@/app/api/captcha/challenge/route';

describe('optional CAPTCHA (none | altcha | turnstile)', () => {
  const keys = [
    'CAPTCHA_PROVIDER',
    'ALTCHA_HMAC_KEY',
    'TURNSTILE_SECRET_KEY',
    'TURNSTILE_SITE_KEY',
    'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
    'AUTH_SECRET',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    process.env.AUTH_SECRET = 'test-captcha-secret-at-least-32-chars';
    __resetLocalReplayClaimsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('defaults to CAPTCHA_PROVIDER=none and passes cleanly without external accounts', async () => {
    expect(resolveCaptchaProvider()).toBe('none');
    expect(getCaptchaClientConfig()).toEqual({
      provider: 'none',
      challengeUrl: null,
      turnstileSiteKey: null,
    });
    await expect(verifyCaptcha('')).resolves.toBe(true);
  });

  it('agrees with the form config: an admin turning captcha off beats the env provider', async () => {
    process.env.CAPTCHA_PROVIDER = 'altcha';
    await setSetting('CAPTCHA_PROVIDER', 'none');
    try {
      expect((await getInstanceConfig()).captcha.provider).toBe('none');
      await expect(verifyCaptcha('')).resolves.toBe(true);
    } finally {
      await setSetting('CAPTCHA_PROVIDER', null);
    }
  });

  it('does not demand a token when only a Turnstile secret is set and forms show no widget', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'cf-secret';
    expect((await getInstanceConfig()).captcha.provider).toBe('none');
    await expect(verifyCaptcha('')).resolves.toBe(true);
  });

  it('generates and verifies HMAC-signed SHA-256 ALTCHA PoW challenges', async () => {
    process.env.CAPTCHA_PROVIDER = 'altcha';
    expect(resolveCaptchaProvider()).toBe('altcha');
    expect(getCaptchaClientConfig()).toEqual({
      provider: 'altcha',
      challengeUrl: '/api/captcha/challenge',
      turnstileSiteKey: null,
    });

    // GET /api/captcha/challenge returns a valid challenge
    const routeRes = await getChallenge();
    expect(routeRes.status).toBe(200);
    expect(routeRes.headers.get('cache-control')).toContain('no-store');
    const routeChallenge = (await routeRes.json()) as {
      algorithm: string;
      challenge: string;
      salt: string;
      signature: string;
    };
    expect(routeChallenge.algorithm).toBe('SHA-256');
    expect(routeChallenge.signature).toBeTruthy();

    // Create a small-bound challenge for fast deterministic solving in tests
    const challenge = await createAltchaChallenge({ maxNumber: 500 });
    const solved = await solveChallenge(
      challenge.challenge,
      challenge.salt,
      challenge.algorithm,
      500,
    ).promise;
    expect(solved).not.toBeNull();

    const payloadB64 = Buffer.from(
      JSON.stringify({
        algorithm: challenge.algorithm,
        challenge: challenge.challenge,
        number: solved!.number,
        salt: challenge.salt,
        signature: challenge.signature,
      }),
      'utf8',
    ).toString('base64');

    await expect(verifyCaptcha(payloadB64)).resolves.toBe(true);

    // Replay of the exact same solved challenge MUST fail closed (single-use)
    await expect(verifyCaptcha(payloadB64)).resolves.toBe(false);

    // ALTCHA_HMAC_KEY takes precedence over AUTH_SECRET and throws in prod when neither is set
    expect(
      resolveAltchaHmacKey({
        ALTCHA_HMAC_KEY: 'dedicated-altcha-key',
        AUTH_SECRET: 'other-secret',
      }),
    ).not.toBe(resolveAltchaHmacKey({ AUTH_SECRET: 'other-secret' }));
    expect(() => resolveAltchaHmacKey({ NODE_ENV: 'production' })).toThrow(
      /ALTCHA_HMAC_KEY or AUTH_SECRET/,
    );

    // Empty / tampered payloads fail closed
    await expect(verifyCaptcha('')).resolves.toBe(false);
    const tampered = Buffer.from(
      JSON.stringify({
        algorithm: challenge.algorithm,
        challenge: challenge.challenge,
        number: solved!.number + 1,
        salt: challenge.salt,
        signature: challenge.signature,
      }),
      'utf8',
    ).toString('base64');
    await expect(verifyCaptcha(tampered)).resolves.toBe(false);

    // Expired challenge fails closed
    const expired = await createAltchaChallenge({
      maxNumber: 100,
      nowMs: Date.now() - 600_000,
      ttlMs: 1_000,
    });
    const expiredSolved = await solveChallenge(
      expired.challenge,
      expired.salt,
      expired.algorithm,
      100,
    ).promise;
    expect(expiredSolved).not.toBeNull();
    const expiredPayload = Buffer.from(
      JSON.stringify({
        algorithm: expired.algorithm,
        challenge: expired.challenge,
        number: expiredSolved!.number,
        salt: expired.salt,
        signature: expired.signature,
      }),
      'utf8',
    ).toString('base64');
    await expect(verifyCaptcha(expiredPayload)).resolves.toBe(false);
  });

  it('verifies Cloudflare Turnstile when CAPTCHA_PROVIDER=turnstile and fails closed on errors', async () => {
    process.env.CAPTCHA_PROVIDER = 'turnstile';
    process.env.TURNSTILE_SECRET_KEY = 'cf-secret';
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'cf-site';

    await expect(verifyCaptcha('')).resolves.toBe(false);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false }), { status: 200 }),
      )
      .mockRejectedValueOnce(new Error('network down'));

    await expect(verifyCaptcha('valid-token')).resolves.toBe(true);
    await expect(verifyCaptcha('bad-token')).resolves.toBe(false);
    await expect(verifyCaptcha('outage-token')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
