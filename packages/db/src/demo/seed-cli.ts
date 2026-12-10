/**
 * One-command production seeder for the public `/demo` showcase. Idempotent —
 * safe to run on every deploy (it upserts the demo account and replaces its
 * listing set). Run it from the VPS using the same one-shot container the
 * migrations use (it already has DATABASE_URL + R2_PUBLIC_BASE_URL via .env):
 *
 *   docker compose -f docker-compose.prod.yml run --rm migrate \
 *     pnpm -F @reeltor/db demo:seed
 *
 * Asset gate: instead of S3 HeadObject (which needs a read-scoped R2 token), it
 * probes the PUBLIC bucket URL (R2_PUBLIC_BASE_URL, e.g. https://cdn.example.com)
 * over HTTP — the same URL the app serves media from. A key that 404s (e.g. the
 * agent avatar, which is served from the static brand logo instead) is left
 * UNATTACHED rather than stored as a dead reference, so the demo never renders a
 * broken image. With no public base configured (local dev) it attaches every
 * catalogue asset unconditionally.
 *
 * DEMO_AGENT_EMAIL keys the demo user row; it defaults to the same value the
 * wa-runner demo bootstrap uses so both converge on ONE demo account.
 */
import { seedDemoAccount } from './seed-demo-account';
import { formatDemoVerification, verifyDemoAccount } from './verify-demo-account';
import { CATALOGUE_AR } from './catalogue-ar';

const PUBLIC_BASE = process.env.R2_PUBLIC_BASE_URL?.replace(/\/+$/, '');
const EMAIL = process.env.DEMO_AGENT_EMAIL ?? 'demo@reeltor.local';

// Mirror publicAssetUrl's per-segment encoding so the probed URL matches the
// one the app will resolve for the same key.
function publicUrlFor(key: string): string {
  const path = key
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `${PUBLIC_BASE}/${path}`;
}

async function assetExists(key: string): Promise<boolean> {
  if (!PUBLIC_BASE) return true; // dev/local: can't probe → attach all
  try {
    // Ranged GET (1 byte) rather than HEAD: some CDN edges answer HEAD
    // inconsistently, while a ranged GET is reliably 200/206 when present.
    const res = await fetch(publicUrlFor(key), { headers: { Range: 'bytes=0-0' } });
    return res.status === 200 || res.status === 206;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  console.log(
    `[demo:seed] email=${EMAIL} publicBase=${PUBLIC_BASE ?? '(unset → attach all)'} listings=${CATALOGUE_AR.listings.length}`,
  );
  const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR, assetExists });
  console.log(`[demo:seed] done — demo userId=${userId}`);

  // Self-verify after seed so a deploy that attaches incomplete media fails loudly.
  const verification = await verifyDemoAccount({
    email: EMAIL,
    catalogue: CATALOGUE_AR,
    assetExists: PUBLIC_BASE ? assetExists : undefined,
  });
  console.log(formatDemoVerification(verification));
  if (!verification.ok) {
    throw new Error('demo:seed completed but verification failed — media integrity broken');
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('[demo:seed] FAILED:', err?.stack ?? err?.message ?? err);
    process.exit(1);
  },
);
