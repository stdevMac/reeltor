import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    globalSetup: [resolve(here, 'tests/global-setup.ts')],
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    maxWorkers: 1,
    minWorkers: 1,
    maxConcurrency: 1,
    // DB-backed tests mutate shared Postgres tables; keep files serial to avoid
    // one fixture cleanup deleting another file's seeded rows mid-test.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 20_000,
  },
});
