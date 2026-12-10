import { verifyCaptcha } from '@/lib/captcha';

export type TurnstileMode = 'enabled' | 'disabled';

/**
 * Resolve Turnstile mode from `(secret, siteKey)`.
 *
 * Both present → 'enabled'; otherwise → 'disabled'. Self-hosted deployments
 * default to `CAPTCHA_PROVIDER=none` (or self-hosted `altcha`), so Turnstile
 * is strictly optional and never boot-crashes the server.
 */
export function resolveTurnstileMode(
  secret: string | undefined | null,
  siteKey: string | undefined | null,
): TurnstileMode {
  const hasSecret = !!secret?.trim();
  const hasSiteKey = !!siteKey?.trim();
  if (hasSecret && hasSiteKey) return 'enabled';
  return 'disabled';
}

/**
 * Backward-compatible alias delegating to the unified `verifyCaptcha()`
 * supporting `CAPTCHA_PROVIDER=none|altcha|turnstile`.
 */
export async function verifyTurnstile(token: string): Promise<boolean> {
  return verifyCaptcha(token);
}
