import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIGRATION_LOCK_TIMEOUT_MS,
  DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS,
  isNonTransactional,
  listMigrationFiles,
  migrationConnectionOptions,
  migrationLockTimeoutMs,
  migrationStatementTimeoutMs,
  splitSqlStatements,
  stripTxControl,
} from './migrate';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

describe('migrate helpers', () => {
  it('lists every migration in order', () => {
    const files = listMigrationFiles(MIGRATIONS_DIR);
    expect(files).toEqual([
      '0001_init.sql',
      '0002_listing_title_and_area.sql',
    ]);
  });

  it('0001_init.sql preserves critical non-Drizzle Postgres objects', () => {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, '0001_init.sql'), 'utf8');
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS btree_gist;');
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm;');
    expect(sql).toContain('viewings_no_overlap');
    expect(sql).toContain('conversations_buyer_name_trgm_idx');
    expect(sql).toContain('enforce_workspace_link_scope');
    expect(sql).toContain('enforce_active_team_assignee');
    expect(sql).toContain('prevent_user_delete_with_open_workspace_mutation');
    expect(sql).toContain('org_display_name_chars_valid');
    expect(sql).not.toContain('credit_operations');
    expect(sql).not.toContain('credit_ledger');
  });

  it('strips top-level BEGIN/COMMIT but preserves dollar-quoted PL/pgSQL BEGIN', () => {
    const input = [
      'BEGIN;',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$',
      'BEGIN',
      '  PERFORM 1;',
      'END;',
      '$$;',
      'COMMIT;',
    ].join('\n');
    const stripped = stripTxControl(input);
    expect(stripped).not.toMatch(/^BEGIN;$/m);
    expect(stripped).not.toMatch(/^COMMIT;$/m);
    expect(stripped).toContain('BEGIN\n  PERFORM 1;');
  });

  it('splits SQL statements respecting dollar quotes and string literals', () => {
    const stmts = splitSqlStatements(
      "SELECT 'a;b'; DO $$ BEGIN PERFORM 1; END $$; SELECT 2;",
    );
    expect(stmts).toHaveLength(3);
  });

  it('detects non-transactional DDL', () => {
    expect(isNonTransactional('CREATE INDEX CONCURRENTLY foo ON bar(a);')).toBe(true);
    expect(isNonTransactional('CREATE TABLE foo (id int);')).toBe(false);
  });

  it('validates lock and statement timeout options', () => {
    expect(migrationLockTimeoutMs(undefined)).toBe(DEFAULT_MIGRATION_LOCK_TIMEOUT_MS);
    expect(migrationStatementTimeoutMs(undefined)).toBe(
      DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS,
    );
    expect(() => migrationLockTimeoutMs('0')).toThrow();
    expect(migrationStatementTimeoutMs('0')).toBe(0);
    expect(migrationConnectionOptions({}).max).toBe(1);
  });
});
