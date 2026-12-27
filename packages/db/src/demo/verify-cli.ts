/**
 * Read-only check of the public `/demo` showcase. Exits non-zero when listings,
 * photos or videos are missing from the database.
 *
 *   docker compose exec -T worker \
 *     node_modules/.bin/tsx node_modules/@reeltor/db/src/demo/verify-cli.ts
 */
import { verifyDemoAccount, formatDemoVerification } from './verify-demo-account';
import { CATALOGUE_AR } from './catalogue-ar';

const EMAIL = process.env.DEMO_AGENT_EMAIL ?? 'demo@reeltor.local';

async function main(): Promise<number> {
  const result = await verifyDemoAccount({ email: EMAIL, catalogue: CATALOGUE_AR });
  console.log(formatDemoVerification(result));
  return result.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error('[demo:verify] FAILED:', err?.stack ?? err?.message ?? err);
    process.exit(1);
  },
);
