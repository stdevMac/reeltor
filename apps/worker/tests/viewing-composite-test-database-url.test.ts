import { describe, expect, it } from 'vitest';
import { resolveViewingCompositeTestDatabaseUrl } from './viewing-composite-test-database-url.js';

describe('viewing composite destructive test database selection', () => {
  it('accepts an explicit local dedicated database ending in _test', () => {
    const url =
      'postgres://reeltor:reeltor@localhost:5433/reeltor_viewing_composite_test';
    expect(resolveViewingCompositeTestDatabaseUrl({
      WORKER_TEST_DATABASE_URL: url,
    })).toBe(url);
  });

  for (const [label, env] of [
    ['missing explicit URL', {}],
    ['shared worker database', {
      WORKER_TEST_DATABASE_URL:
        'postgres://reeltor:reeltor@localhost:5433/reeltor_test',
    }],
    ['remote database', {
      WORKER_TEST_DATABASE_URL:
        'postgres://reeltor:reeltor@db.example.com/reeltor_viewing_composite_test',
    }],
    ['non-disposable database name', {
      WORKER_TEST_DATABASE_URL:
        'postgres://reeltor:reeltor@localhost:5433/reeltor_viewing_composite',
    }],
  ] as const) {
    it(`rejects ${label} before database initialization`, () => {
      expect(() => resolveViewingCompositeTestDatabaseUrl(env)).toThrow(
        /dedicated viewing composite test database/i,
      );
    });
  }
});
