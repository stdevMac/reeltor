import { describe, expect, it } from 'vitest';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

describe('worker DB-backed test database selection', () => {
  it('prefers an explicit dedicated worker test database', () => {
    expect(
      resolveWorkerTestDatabaseUrl({
        WORKER_TEST_DATABASE_URL:
          'postgres://reeltor@127.0.0.1:55432/reeltor_readiness_test',
        DATABASE_URL: 'postgres://prod.example/reeltor',
      }),
    ).toBe('postgres://reeltor@127.0.0.1:55432/reeltor_readiness_test');
  });

  it('ignores vitest injected DATABASE_URL and uses the local test fallback', () => {
    expect(
      resolveWorkerTestDatabaseUrl({
        DATABASE_URL: 'postgres://stub:stub@localhost:1/stub',
      }),
    ).toBe('postgres://reeltor:reeltor@localhost:5433/reeltor_test');
  });

  for (const unsafe of [
    'postgres://prod.example/reeltor',
    'postgres://staging.example/reeltor_staging',
    'postgres://localhost/postgres',
    'not a database url',
    'https://localhost/reeltor_test',
    'postgres://localhost/reeltor_test%ZZ',
  ]) {
    it(`rejects unsafe worker test URL ${JSON.stringify(unsafe)}`, () => {
      expect(() =>
        resolveWorkerTestDatabaseUrl({ WORKER_TEST_DATABASE_URL: unsafe }),
      ).toThrow(/worker test database/i);
    });
  }

  it('accepts the existing local reeltor_test convention', () => {
    expect(
      resolveWorkerTestDatabaseUrl({
        WORKER_TEST_DATABASE_URL:
          'postgresql://reeltor:reeltor@localhost:5433/reeltor_test',
      }),
    ).toContain('/reeltor_test');
  });

  it('fails before the caller can initialize a database client', () => {
    let databaseInitialized = false;
    const initializeDatabase = () => {
      const url = resolveWorkerTestDatabaseUrl({
        WORKER_TEST_DATABASE_URL: 'postgres://prod.example/reeltor',
      });
      databaseInitialized = true;
      return url;
    };

    expect(initializeDatabase).toThrow(/worker test database/i);
    expect(databaseInitialized).toBe(false);
  });
});
