import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    environment: 'node',
    pool: 'forks',
    // Every file shares one test database and truncates it between tests.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
