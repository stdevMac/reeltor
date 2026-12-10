import { execFileSync } from 'node:child_process';

// H4 (UX-REVIEW-2026-05-23): tests default to the SEPARATE `reeltor_test`
// database, never the dev `reeltor` DB. Override with DATABASE_URL only when
// running against a one-off DB (e.g. CI ephemeral instance).
const url =
  process.env.DATABASE_URL ??
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';
process.env.DATABASE_URL = url;
process.env.MARKETING_RETENTION_HMAC_KEY ??=
  'test-marketing-retention-key-at-least-32-bytes';

// Optional bootstrap: push schema before suites run.
// Enable with REELTOR_TEST_PUSH=1 (scripts/test-db.sh sets this).
if (process.env.REELTOR_TEST_PUSH === '1') {
  execFileSync('pnpm', ['db:push'], { stdio: 'inherit' });
}
