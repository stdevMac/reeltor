// @reeltor/listings transitively re-exports a `db` value from @reeltor/db,
// which requires DATABASE_URL at module-load. The conversation tests never
// touch Postgres, but the eager import still needs a URL — point at the
// test DB anyway (H4) so a stray query can't write to the dev DB.
process.env.DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';
