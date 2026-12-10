/**
 * Read-only production verifier for the public `/demo` showcase.
 *
 *   docker compose -f docker-compose.prod.yml run --rm migrate \
 *     pnpm -F @reeltor/db demo:verify
 *
 * Performs DB integrity checks and optional public-URL probes (same gate as
 * demo:seed). Exits non-zero on empty/missing media so post-deploy smoke can
 * fail the release.
 */
import { verifyDemoAccount, formatDemoVerification } from './verify-demo-account';
import { CATALOGUE_AR } from './catalogue-ar';

const PUBLIC_BASE = process.env.R2_PUBLIC_BASE_URL?.replace(/\/+$/, '');
const EMAIL = process.env.DEMO_AGENT_EMAIL ?? 'demo@reeltor.local';
const SKIP_R2 = process.env.DEMO_VERIFY_SKIP_R2 === '1';

function publicUrlFor(key: string): string {
  const path = key
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `${PUBLIC_BASE}/${path}`;
}

async function assetExists(key: string): Promise<boolean> {
  if (!PUBLIC_BASE) return true;
  try {
    const res = await fetch(publicUrlFor(key), { headers: { Range: 'bytes=0-0' } });
    return res.status === 200 || res.status === 206;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  console.log(
    `[demo:verify] email=${EMAIL} publicBase=${PUBLIC_BASE ?? '(unset)'} skipR2=${SKIP_R2}`,
  );
  const result = await verifyDemoAccount({
    email: EMAIL,
    catalogue: CATALOGUE_AR,
    assetExists: SKIP_R2 || !PUBLIC_BASE ? undefined : assetExists,
  });
  console.log(formatDemoVerification(result));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

main().then(
  () => {
    if (process.exitCode && process.exitCode !== 0) process.exit(process.exitCode);
  },
  (err) => {
    console.error('[demo:verify] FAILED:', err?.stack ?? err?.message ?? err);
    process.exit(1);
  },
);
