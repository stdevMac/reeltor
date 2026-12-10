#!/usr/bin/env node
/**
 * Staging provider smoke — scripts only, no live spin-up.
 *
 * Fail-closed unless STAGING_SMOKE_ALLOW=1 and STAGING_BASE_URL point at a
 * non-production host. Does not create AWS resources or charge providers
 * unless explicitly configured with test keys under operator auth.
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    help: { type: 'boolean', short: 'h', default: false },
    check: { type: 'string', default: 'all' },
  },
  strict: true,
});

const CHECKS = [
  'health',
  'ready',
  'sign-in-path',
  'stripe-test-mode-guard',
  'r2-roundtrip',
  'resend-allowlist',
  'kapso-test-number',
  'low-cost-video-canary',
];

function usage() {
  console.log(`Usage: node saas/scripts/staging-provider-smoke.mjs [--check all|name]

Environment (required for live checks):
  STAGING_SMOKE_ALLOW=1
  STAGING_BASE_URL=https://staging.example   # must not be production
  # Optional provider test credentials — never production secrets:
  # STAGING_STRIPE_SECRET_KEY=sk_test_...
  # STAGING_R2_* ...

Checks: ${CHECKS.join(', ')}
`);
}

if (values.help) {
  usage();
  process.exit(0);
}

if (process.env.STAGING_SMOKE_ALLOW !== '1') {
  console.error(
    JSON.stringify(
      {
        status: 'BLOCKED_PENDING_AUTH',
        message:
          'Set STAGING_SMOKE_ALLOW=1 only after staging exists and operator authorizes provider test spend.',
        next: [
          'Provision isolated staging (terraform/staging — requires auth)',
          'Seed synthetic users (no real PII)',
          'export STAGING_SMOKE_ALLOW=1 STAGING_BASE_URL=https://<staging-host>',
          'node saas/scripts/staging-provider-smoke.mjs --check health',
        ],
      },
      null,
      2,
    ),
  );
  process.exit(2);
}

const base = process.env.STAGING_BASE_URL || '';
if (!base || /^(?:reeltor\.opsprint\.ai|tryrealtor\.app)$/i.test(new URL(base).hostname)) {
  console.error('Refusing: STAGING_BASE_URL missing or looks like production.');
  process.exit(2);
}

const selected =
  values.check === 'all' ? CHECKS : CHECKS.filter((c) => c === values.check);
if (selected.length === 0) {
  console.error(`Unknown check: ${values.check}`);
  process.exit(1);
}

const results = [];
for (const check of selected) {
  if (check === 'health' || check === 'ready') {
    const path = check === 'health' ? '/api/health' : '/api/ready';
    try {
      const res = await fetch(new URL(path, base), {
        signal: AbortSignal.timeout(10_000),
      });
      results.push({
        check,
        status: res.ok ? 'PASS' : 'FAIL',
        httpStatus: res.status,
      });
    } catch (err) {
      results.push({
        check,
        status: 'FAIL',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    continue;
  }

  // Remaining checks need provider fixtures — leave BLOCKED until wired.
  results.push({
    check,
    status: 'BLOCKED_PENDING_AUTH',
    message: 'Provider fixture not executed in source-only mode',
  });
}

console.log(JSON.stringify({ base, results }, null, 2));
const failed = results.some((r) => r.status === 'FAIL');
process.exit(failed ? 1 : 0);
