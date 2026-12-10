import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    testTimeout: 30_000,
    // DB-backed suites (e.g. video-output-persistence) import @reeltor/db at
    // load time; without DATABASE_URL the whole file fails to collect. Match
    // apps/web tests/_setup.ts default (shell DATABASE_URL still overrides).
    env: {
      DATABASE_URL:
        process.env.DATABASE_URL ??
        'postgres://reeltor:reeltor@localhost:5433/reeltor_test',
    },
  },
});
