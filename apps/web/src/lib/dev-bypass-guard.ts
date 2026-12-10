/**
 * S4: DEV_BYPASS_AUTH must never run against a production-facing deploy URL,
 * even when NODE_ENV is unset/mis-set (container images often omit NODE_ENV
 * while still shipping APP_URL=https://example.com).
 */

export function isLocalDevHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  );
}

/** True when the URL points at a non-local host (production-facing). */
export function isProductionFacingUrl(value: string | undefined | null): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  try {
    const url = new URL(trimmed);
    return !isLocalDevHost(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Gate DEV_BYPASS_AUTH behind positive proof of a non-production environment.
 *
 * The old logic was a blocklist: it threw only on a production NODE_ENV or a
 * production-facing URL. That let a bare env through, so a container image
 * shipped with DEV_BYPASS_AUTH=1 and no NODE_ENV / no URL envs served with auth
 * silently disabled. This flips to a positive-proof allowlist: the bypass is
 * permitted ONLY when we can prove we are not in production, and the two
 * hard-refusal conditions (production NODE_ENV or a prod-facing URL) still take
 * precedence and always throw.
 *
 * The proof set is exactly {NODE_ENV in development/test} OR {a URL env parses to
 * a recognized local host} because those are the only signals that hold in a
 * genuine local run and never hold in a shipped prod image: `next dev` sets
 * NODE_ENV=development and vitest sets NODE_ENV=test (so both cover real dev and
 * CI), and a hand-run local smoke sets a localhost APP_URL/AUTH_URL. A prod
 * container has NODE_ENV=production (caught by the hard refusal) or an unset
 * NODE_ENV with a public URL (also caught), and never carries a localhost URL.
 *
 * NEXT_PHASE skips the guard so Next build can still evaluate modules.
 */
export function assertDevBypassSafe(env: {
  DEV_BYPASS_AUTH?: string | undefined;
  NODE_ENV?: string | undefined;
  NEXT_PHASE?: string | undefined;
  APP_URL?: string | undefined;
  AUTH_URL?: string | undefined;
  NEXTAUTH_URL?: string | undefined;
} = process.env): void {
  if (env.DEV_BYPASS_AUTH !== '1') return;
  if (env.NEXT_PHASE) return;

  const nodeEnvProd = env.NODE_ENV === 'production';
  const prodUrl =
    isProductionFacingUrl(env.APP_URL) ||
    isProductionFacingUrl(env.AUTH_URL) ||
    isProductionFacingUrl(env.NEXTAUTH_URL);

  // Hard refusals take precedence over any proof below.
  if (nodeEnvProd || prodUrl) {
    throw new Error(
      'DEV_BYPASS_AUTH=1 must NEVER be set against a production deploy. ' +
        'Refusing to start: NODE_ENV=production and/or APP_URL/AUTH_URL point at a non-local host. ' +
        'Unset DEV_BYPASS_AUTH (or use localhost APP_URL for local smoke).',
    );
  }

  const nodeEnvNonProd = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  const localUrl =
    isLocalDevUrl(env.APP_URL) ||
    isLocalDevUrl(env.AUTH_URL) ||
    isLocalDevUrl(env.NEXTAUTH_URL);

  if (!nodeEnvNonProd && !localUrl) {
    throw new Error(
      'DEV_BYPASS_AUTH=1 needs positive proof of a non-production environment. ' +
        'Refusing to start: NODE_ENV is not development or test, and no APP_URL/AUTH_URL/NEXTAUTH_URL points at localhost. ' +
        'Set NODE_ENV=development or a localhost AUTH_URL for local smoke, or unset DEV_BYPASS_AUTH.',
    );
  }
}

/** True when the URL parses to a recognized local dev host. */
function isLocalDevUrl(value: string | undefined | null): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  try {
    return isLocalDevHost(new URL(trimmed).hostname);
  } catch {
    return false;
  }
}
