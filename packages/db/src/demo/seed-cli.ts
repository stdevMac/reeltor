/**
 * Seeds the public `/demo` showcase. Safe to run again: it upserts the demo
 * account and replaces its listings. The photos and videos ship with the web
 * app (apps/web/public/samples/demo), so nothing has to be uploaded first.
 *
 *   docker compose exec -T worker \
 *     node_modules/.bin/tsx node_modules/@reeltor/db/src/demo/seed-cli.ts
 */
import { seedDemoAccount } from './seed-demo-account';
import { formatDemoVerification, verifyDemoAccount } from './verify-demo-account';
import { CATALOGUE_AR } from './catalogue-ar';

const EMAIL = process.env.DEMO_AGENT_EMAIL ?? 'demo@reeltor.local';

async function main(): Promise<void> {
  console.log(`[demo:seed] email=${EMAIL} listings=${CATALOGUE_AR.listings.length}`);
  const { userId } = await seedDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
  console.log(`[demo:seed] done, demo userId=${userId}`);

  const verification = await verifyDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
  console.log(formatDemoVerification(verification));
  if (!verification.ok) {
    throw new Error('demo:seed finished, but the demo account failed verification');
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('[demo:seed] FAILED:', err?.stack ?? err?.message ?? err);
    process.exit(1);
  },
);
