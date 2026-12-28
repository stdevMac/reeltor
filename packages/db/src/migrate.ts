/**
 * Fail-closed SQL migration runner.
 *
 * Applies hand-written SQL migrations under packages/db/migrations/*.sql in
 * filename order, tracking applied files in `_migrations`. Runs cleanly on
 * both fresh empty databases (starting from `0001_init.sql`) and existing
 * tracked databases.
 *
 * Subcommands (process.argv[2], default 'up'):
 *   up      apply all pending migrations in filename order
 *   status  print APPLIED/PENDING for each migration file
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const DEFAULT_URL = 'postgres://reeltor:reeltor@localhost:5433/reeltor';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

const ENSURE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS _migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);`;

export const DEFAULT_MIGRATION_LOCK_TIMEOUT_MS = 5_000;
const MAX_MIGRATION_LOCK_TIMEOUT_MS = 60_000;
export const DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS = 600_000;
const MAX_MIGRATION_STATEMENT_TIMEOUT_MS = 3_600_000;

type Sql = ReturnType<typeof postgres>;

export function listMigrationFiles(dir: string = MIGRATIONS_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export function stripTxControl(sql: string): string {
  let dollarTag: string | null = null;
  let inBlockComment = false;
  let inSingleQuote = false;

  return sql
    .split('\n')
    .filter((line) => {
      const insideDollarQuote = dollarTag !== null;
      for (let i = 0; i < line.length; i += 1) {
        if (dollarTag !== null) {
          if (line.startsWith(dollarTag, i)) {
            i += dollarTag.length - 1;
            dollarTag = null;
          }
          continue;
        }
        if (inBlockComment) {
          if (line.startsWith('*/', i)) {
            inBlockComment = false;
            i += 1;
          }
          continue;
        }
        if (inSingleQuote) {
          if (line[i] === "'" && line[i + 1] === "'") {
            i += 1;
          } else if (line[i] === "'") {
            inSingleQuote = false;
          }
          continue;
        }
        if (line.startsWith('--', i)) break;
        if (line.startsWith('/*', i)) {
          inBlockComment = true;
          i += 1;
          continue;
        }
        if (line[i] === "'") {
          inSingleQuote = true;
          continue;
        }
        if (line[i] === '$') {
          const tag = line.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
          if (tag) {
            dollarTag = tag;
            i += tag.length - 1;
          }
        }
      }

      if (insideDollarQuote) return true;
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;?\s*$/i.test(line)) return false;
      if (/^\s*\\/.test(line)) return false;
      return true;
    })
    .join('\n');
}

export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < sql.length; ) {
    const ch = sql[i]!;
    const next = i + 1 < sql.length ? sql[i + 1] : '';
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      cur += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2);
      const stop = close === -1 ? sql.length : close + 2;
      cur += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'") {
      const start = i;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      cur += sql.slice(start, i);
      continue;
    }
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const close = sql.indexOf(tag, i + tag.length);
        const stop = close === -1 ? sql.length : close + tag.length;
        cur += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === ';') {
      const trimmed = cur.trim();
      if (trimmed) out.push(trimmed);
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  const tail = cur.trim();
  if (tail) out.push(tail);
  return out;
}

export function isNonTransactional(sql: string): boolean {
  return (
    /^\s*--\s*migrate:non-transactional\s*$/m.test(sql) ||
    /\bCREATE\s+INDEX\s+CONCURRENTLY\b/i.test(sql) ||
    /\bDROP\s+INDEX\s+CONCURRENTLY\b/i.test(sql) ||
    /\bREINDEX\b[\s\S]*\bCONCURRENTLY\b/i.test(sql) ||
    /\b(CREATE|DROP)\s+DATABASE\b/i.test(sql) ||
    /\b(CREATE|DROP)\s+TABLESPACE\b/i.test(sql) ||
    /\bALTER\s+SYSTEM\b/i.test(sql) ||
    /\bVACUUM\b/i.test(sql)
  );
}

function parseTimeoutMs(
  envName: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${envName} must be an integer number of milliseconds`);
  }
  const timeout = Number(raw);
  if (timeout < min || timeout > max) {
    throw new Error(`${envName} must be between ${min} and ${max}`);
  }
  return timeout;
}

export function migrationLockTimeoutMs(
  raw = process.env.MIGRATE_LOCK_TIMEOUT_MS,
): number {
  return parseTimeoutMs(
    'MIGRATE_LOCK_TIMEOUT_MS',
    raw,
    DEFAULT_MIGRATION_LOCK_TIMEOUT_MS,
    1,
    MAX_MIGRATION_LOCK_TIMEOUT_MS,
  );
}

export function migrationStatementTimeoutMs(
  raw = process.env.MIGRATE_STATEMENT_TIMEOUT_MS,
): number {
  return parseTimeoutMs(
    'MIGRATE_STATEMENT_TIMEOUT_MS',
    raw,
    DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS,
    0,
    MAX_MIGRATION_STATEMENT_TIMEOUT_MS,
  );
}

export function migrationConnectionOptions(
  env: NodeJS.ProcessEnv = process.env,
): {
  max: 1;
  connection: { lock_timeout: number; statement_timeout: number };
} {
  return {
    max: 1,
    connection: {
      lock_timeout: migrationLockTimeoutMs(env.MIGRATE_LOCK_TIMEOUT_MS),
      statement_timeout: migrationStatementTimeoutMs(
        env.MIGRATE_STATEMENT_TIMEOUT_MS,
      ),
    },
  };
}

async function appliedSet(sql: Sql): Promise<Set<string>> {
  const rows = await sql<{ name: string }[]>`SELECT name FROM _migrations`;
  return new Set(rows.map((r) => r.name));
}

async function runStatus(sql: Sql): Promise<void> {
  await sql.unsafe(ENSURE_TABLE_SQL);
  const applied = await appliedSet(sql);
  const files = listMigrationFiles(MIGRATIONS_DIR);
  for (const name of files) {
    console.log(`${applied.has(name) ? 'APPLIED' : 'PENDING'}\t${name}`);
  }
  const pending = files.filter((f) => !applied.has(f)).length;
  console.log(`\n${files.length} migrations, ${pending} pending`);
}

async function applyMigration(
  sql: Sql,
  name: string,
  cleaned: string,
): Promise<'transactional' | 'non-transactional'> {
  if (isNonTransactional(cleaned)) {
    for (const stmt of splitSqlStatements(cleaned)) {
      await sql.unsafe(stmt);
    }
    await sql.unsafe('INSERT INTO _migrations (name) VALUES ($1)', [name]);
    return 'non-transactional';
  }
  await sql.begin(async (tx) => {
    await tx.unsafe(cleaned);
    await tx.unsafe('INSERT INTO _migrations (name) VALUES ($1)', [name]);
  });
  return 'transactional';
}

/**
 * Two starters (a PaaS running two web instances, an operator's manual run) must
 * not apply the same file twice. The lock belongs to the session, so it goes away
 * with the connection. lock_timeout is meant for table locks held by live
 * traffic; waiting here for the other runner is fine up to statement_timeout.
 */
async function waitForOtherRunners(sql: Sql): Promise<void> {
  await sql.unsafe('SET lock_timeout = 0');
  await sql.unsafe("SELECT pg_advisory_lock(hashtext('reeltor:migrate'))");
  await sql.unsafe('RESET lock_timeout');
}

async function runUp(sql: Sql): Promise<void> {
  await waitForOtherRunners(sql);
  await sql.unsafe(ENSURE_TABLE_SQL);
  const applied = await appliedSet(sql);
  const files = listMigrationFiles(MIGRATIONS_DIR);
  const pending = files.filter((f) => !applied.has(f));

  let count = 0;
  for (const name of pending) {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
    const cleaned = stripTxControl(raw);
    try {
      const mode = await applyMigration(sql, name, cleaned);
      console.log(
        mode === 'non-transactional'
          ? `applied ${name} (non-transactional)`
          : `applied ${name}`,
      );
      count += 1;
    } catch (err) {
      console.error(`\nFAIL-CLOSED: migration failed: ${name}`);
      console.error(err);
      process.exit(1);
    }
  }

  console.log(`\n${count} applied, ${files.length - pending.length} already up-to-date`);
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'up';
  // Local checkouts keep DATABASE_URL in the repository's root .env file.
  const rootEnvFile = path.resolve(__dirname, '..', '..', '..', '.env');
  if (!process.env.DATABASE_URL && existsSync(rootEnvFile)) {
    process.loadEnvFile(rootEnvFile);
  }
  const url = process.env.DATABASE_URL || DEFAULT_URL;
  const options = migrationConnectionOptions();
  console.log(
    `migrate ${cmd}: lock_timeout=${options.connection.lock_timeout}ms ` +
      `statement_timeout=${options.connection.statement_timeout}ms`,
  );
  // Postgres NOTICEs (truncated identifiers, "does not exist, skipping") are
  // expected during the genesis migration and only bury real errors.
  const sql = postgres(url, { ...options, onnotice: () => {} });
  try {
    if (cmd === 'status') {
      await runStatus(sql);
    } else if (cmd === 'up') {
      await runUp(sql);
    } else {
      console.error(`Unknown subcommand "${cmd}". Expected: up | status`);
      process.exit(2);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function resolveReal(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

const isCli =
  process.argv[1] !== undefined &&
  resolveReal(process.argv[1]) === resolveReal(__filename);

if (isCli) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
