import { defineConfig } from 'vitest/config';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const nextDir = dirname(require.resolve('next/package.json'));

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/.next/**', '**/dist/**', '**/coverage/**'],
    pool: 'threads',
    maxWorkers: 1,
    maxConcurrency: 1,
    // Many DB-backed tests still use broad table cleanup. Keep files serial so
    // one file cannot delete another file's just-seeded user mid-transaction.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 20_000,
    // Playwright browser-suite beforeAll (chromium.launch) needs longer than
    // the default 10s under a full suite; individual beforeAll third-args are
    // not always honored when the pool is saturated.
    hookTimeout: 120_000,
    setupFiles: [
      resolve(here, 'tests/_setup.ts'),
      resolve(here, 'tests/db-isolation.ts'),
    ],
    globalSetup: [resolve(here, 'tests/global-setup.ts')],
  },
  resolve: {
    alias: {
      '@': resolve(here, 'src'),
      // Next 15 ships ESM entrypoints with a `.js` suffix; Vitest must resolve
      // the bare specifiers that next-intl / next-auth import.
      'next/navigation': resolve(nextDir, 'navigation.js'),
      'next/server': resolve(nextDir, 'server.js'),
      'next/headers': resolve(nextDir, 'headers.js'),
      'next/link': resolve(nextDir, 'link.js'),
    },
  },
  // tsconfig has `jsx: preserve` (Next transforms it). For vitest we need
  // esbuild to emit React-19 automatic JSX so component tests don't have to
  // import React explicitly.
  esbuild: {
    jsx: 'automatic',
  },
});
