import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    // A couple of DB-backed worker tests intentionally reset process.env and
    // @reeltor/db's global client cache before dynamic imports. With file-level
    // parallelism those globals race across files; singleFork only guarantees
    // one process, not sequential file execution.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // Stub env vars so module-level DB client init doesn't throw during unit tests.
    // Real DB is never called — tests use fully mocked SweepDeps.
    env: {
      DATABASE_URL: 'postgres://stub:stub@localhost:5432/stub',
      RESEND_API_KEY: 're_stub',
      NEXTAUTH_URL: 'http://localhost:3000',
    },
  },
});
