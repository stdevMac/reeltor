import { createHash, createHmac } from 'node:crypto';
import { createChallenge, verifySolution } from 'altcha-lib';
import { getSettings } from '@reeltor/db';
import { claimSingleUseToken } from '@/lib/rate-limit';

const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const FALLBACK_CAPTCHA_SECRET = 'reeltor-altcha-dev-hmac-secret';
const DEFAULT_ALTCHA_MAX_NUMBER = 50_000;
const DEFAULT_ALTCHA_TTL_MS = 5 * 60_000;
const ALTCHA_REPLAY_TTL_SECONDS = 360; // 6 min (> 5 min challenge TTL)

const CAPTCHA_SETTING_KEYS = [
  'CAPTCHA_PROVIDER',
  'ALTCHA_HMAC_KEY',
  'TURNSTILE_SITE_KEY',
  'TURNSTILE_SECRET_KEY',
] as const;

export type CaptchaProvider = 'none' | 'altcha' | 'turnstile';

export interface CaptchaClientConfig {
  provider: CaptchaProvider;
  challengeUrl: string | null;
  turnstileSiteKey: string | null;
}

/**
 * Resolve the active CAPTCHA provider (`none` | `altcha` | `turnstile`).
 *
 * - Explicit `CAPTCHA_PROVIDER` always wins (`none` is the zero-account default).
 * - When `CAPTCHA_PROVIDER` is unset: preserves backward compatibility by
 *   selecting `turnstile` if `TURNSTILE_SECRET_KEY` is configured, and `none`
 *   otherwise (never crashes boot).
 */
export function resolveCaptchaProvider(
  envObj: Record<string, string | undefined> = process.env,
): CaptchaProvider {
  const explicit = envObj.CAPTCHA_PROVIDER?.trim().toLowerCase();
  if (explicit === 'none' || explicit === 'altcha' || explicit === 'turnstile') {
    return explicit;
  }
  if (envObj.TURNSTILE_SECRET_KEY?.trim()) {
    return 'turnstile';
  }
  return 'none';
}

/**
 * Public client-facing config so forms know whether to render ALTCHA,
 * Cloudflare Turnstile, or no captcha widget.
 */
export function getCaptchaClientConfig(
  envObj: Record<string, string | undefined> = process.env,
): CaptchaClientConfig {
  const provider = resolveCaptchaProvider(envObj);
  if (provider === 'altcha') {
    return {
      provider: 'altcha',
      challengeUrl: '/api/captcha/challenge',
      turnstileSiteKey: null,
    };
  }
  if (provider === 'turnstile') {
    return {
      provider: 'turnstile',
      challengeUrl: null,
      turnstileSiteKey:
        envObj.TURNSTILE_SITE_KEY?.trim() ||
        envObj.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ||
        null,
    };
  }
  return {
    provider: 'none',
    challengeUrl: null,
    turnstileSiteKey: null,
  };
}

/**
 * Load live CAPTCHA settings from `instance_settings` (DB → env → defaults)
 * with graceful fallback to `process.env` when the DB is unavailable.
 */
async function loadLiveCaptchaEnv(): Promise<Record<string, string | undefined>> {
  let live: Record<string, string | undefined> = {};
  try {
    live = await getSettings(CAPTCHA_SETTING_KEYS);
  } catch {
    live = {};
  }

  const effectiveTurnstileSecret =
    live.TURNSTILE_SECRET_KEY?.trim() ||
    process.env.TURNSTILE_SECRET_KEY?.trim() ||
    undefined;

  // settings-store defaults CAPTCHA_PROVIDER to 'none'. Preserve env backward
  // compatibility when TURNSTILE_SECRET_KEY is configured without an explicit
  // CAPTCHA_PROVIDER override.
  const rawLiveProvider = live.CAPTCHA_PROVIDER?.trim().toLowerCase();
  const rawEnvProvider = process.env.CAPTCHA_PROVIDER?.trim().toLowerCase();
  const effectiveProvider =
    rawLiveProvider && rawLiveProvider !== 'none'
      ? rawLiveProvider
      : rawEnvProvider || (effectiveTurnstileSecret ? undefined : rawLiveProvider);

  return {
    ...process.env,
    CAPTCHA_PROVIDER: effectiveProvider,
    ALTCHA_HMAC_KEY: live.ALTCHA_HMAC_KEY ?? process.env.ALTCHA_HMAC_KEY,
    TURNSTILE_SITE_KEY:
      live.TURNSTILE_SITE_KEY ??
      process.env.TURNSTILE_SITE_KEY ??
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: effectiveTurnstileSecret,
  };
}

/**
 * Async variant of `getCaptchaClientConfig()` backed by live `instance_settings`.
 */
export async function getCaptchaClientConfigAsync(): Promise<CaptchaClientConfig> {
  const effectiveEnv = await loadLiveCaptchaEnv();
  return getCaptchaClientConfig(effectiveEnv);
}

export function resolveAltchaHmacKey(
  envObj: Record<string, string | undefined> = process.env,
): string {
  const explicit = envObj.ALTCHA_HMAC_KEY?.trim();
  const authSecret = envObj.AUTH_SECRET?.trim();
  let base: string | null = null;
  if (explicit && explicit !== 'placeholder') {
    base = explicit;
  } else if (authSecret && authSecret !== 'placeholder') {
    base = authSecret;
  }

  if (!base) {
    if (
      envObj.NODE_ENV === 'production' &&
      !envObj.NEXT_PHASE
    ) {
      throw new Error(
        'ALTCHA_HMAC_KEY or AUTH_SECRET must be configured in production.',
      );
    }
    base = FALLBACK_CAPTCHA_SECRET;
  }

  return createHmac('sha256', base)
    .update('reeltor:altcha:v1')
    .digest('hex');
}

function altchaSolutionDigest(token: string): string {
  try {
    const decoded = JSON.parse(
      Buffer.from(token, 'base64').toString('utf8'),
    ) as { challenge?: unknown; salt?: unknown; signature?: unknown };
    if (
      typeof decoded.challenge === 'string' &&
      decoded.challenge.length > 0
    ) {
      const canonical = `${decoded.challenge}|${typeof decoded.salt === 'string' ? decoded.salt : ''}|${typeof decoded.signature === 'string' ? decoded.signature : ''}`;
      return createHash('sha256').update(canonical).digest('hex');
    }
  } catch {
    // fall through to hashing raw token
  }
  return createHash('sha256').update(token).digest('hex');
}

export interface CreateAltchaChallengeOptions {
  maxNumber?: number;
  ttlMs?: number;
  nowMs?: number;
}

/**
 * Generate a self-hosted, HMAC-SHA256-signed ALTCHA Proof-of-Work challenge
 * backed by `ALTCHA_HMAC_KEY` (or `AUTH_SECRET`) — zero external accounts, zero cookies.
 */
export async function createAltchaChallenge(
  opts: CreateAltchaChallengeOptions = {},
) {
  const nowMs = opts.nowMs ?? Date.now();
  const ttlMs = opts.ttlMs ?? DEFAULT_ALTCHA_TTL_MS;
  const maxNumber = opts.maxNumber ?? DEFAULT_ALTCHA_MAX_NUMBER;
  const effectiveEnv = await loadLiveCaptchaEnv();
  return createChallenge({
    hmacKey: resolveAltchaHmacKey(effectiveEnv),
    algorithm: 'SHA-256',
    maxNumber,
    expires: new Date(nowMs + ttlMs),
  });
}

async function verifyCloudflareTurnstile(
  token: string,
  secret: string,
): Promise<boolean> {
  if (!secret || !token) return false;
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch (err) {
    // Fail CLOSED when Turnstile is active so an outage never silently bypasses spam protection.
    console.error('[captcha] turnstile verification failed; rejecting', err);
    return false;
  }
}

/**
 * Verify a CAPTCHA response token according to live `CAPTCHA_PROVIDER`:
 * - `none` (default): always returns `true` (honeypot + rate limits stay active)
 * - `altcha`: verifies HMAC-signed SHA-256 PoW payload + expiry AND atomically
 *   claims the challenge hash in Redis (`SET altcha:used:<sha256> 1 EX 360 NX`)
 *   so each solved challenge is strictly single-use
 * - `turnstile`: verifies token against Cloudflare Turnstile siteverify
 */
export async function verifyCaptcha(
  token: string | null | undefined,
): Promise<boolean> {
  const effectiveEnv = await loadLiveCaptchaEnv();
  const provider = resolveCaptchaProvider(effectiveEnv);
  if (provider === 'none') return true;

  const trimmed = token?.trim() ?? '';
  if (!trimmed) return false;

  if (provider === 'altcha') {
    try {
      const hmacKey = resolveAltchaHmacKey(effectiveEnv);
      const valid = await verifySolution(trimmed, hmacKey, true);
      if (!valid) return false;

      // Single-use replay guard: claim solved challenge atomically for 360s (> 5m TTL).
      const digest = altchaSolutionDigest(trimmed);
      const claimed = await claimSingleUseToken(
        `altcha:used:${digest}`,
        ALTCHA_REPLAY_TTL_SECONDS,
      );
      return claimed;
    } catch (err) {
      console.error('[captcha] altcha verification failed; rejecting', err);
      return false;
    }
  }

  const secret = effectiveEnv.TURNSTILE_SECRET_KEY?.trim() ?? '';
  return verifyCloudflareTurnstile(trimmed, secret);
}
