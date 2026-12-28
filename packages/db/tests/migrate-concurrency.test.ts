import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listMigrationFiles } from '../src/migrate';

const run = promisify(execFile);
const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_NAME = `reeltor_migrate_race_${process.pid}_test`;

function urlFor(database: string): string {
  const url = new URL(
    process.env.DATABASE_URL ?? 'postgres://reeltor:reeltor@localhost:5433/reeltor_test',
  );
  url.pathname = `/${database}`;
  return url.toString();
}

describe('two migration runners on one empty database', () => {
  const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });

  beforeAll(async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB_NAME}`);
  });

  afterAll(async () => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.end({ timeout: 5 });
  });

  it('both succeed and each file is applied once', async () => {
    const migrateUp = () =>
      run(path.join(PACKAGE_DIR, 'node_modules/.bin/tsx'), ['src/migrate.ts', 'up'], {
        cwd: PACKAGE_DIR,
        // Shorter than the first migration: waiting for the other runner is
        // not the table-lock wait this timeout is for.
        env: { ...process.env, DATABASE_URL: urlFor(DB_NAME), MIGRATE_LOCK_TIMEOUT_MS: '50' },
      });
    const results = await Promise.all([migrateUp(), migrateUp()]);

    const files = listMigrationFiles();
    const applied = results.map(({ stdout }) => (stdout.match(/^applied /gm) ?? []).length);
    expect(applied.sort()).toEqual([0, files.length]);
  }, 60_000);
});
