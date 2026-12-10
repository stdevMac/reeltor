// H4 (UX-REVIEW-2026-05-23): pin tests to the SEPARATE `reeltor_test` DB.
const url =
  process.env.DATABASE_URL ??
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';
process.env.DATABASE_URL = url;
