import { createRequire } from 'node:module';
import { afterAll, beforeAll } from 'vitest';

type Sql = {
  <T>(strings: TemplateStringsArray): Promise<T[]>;
  end: (opts?: { timeout?: number }) => Promise<void>;
};

const require = createRequire(import.meta.url);

/** Same guard as global-setup: never truncate anything but a test database. */
export function isTestDatabaseUrl(url: string): boolean {
  return /\/(reeltor_test|test|.+_test|.+-test)(\?|$)/.test(url);
}

/**
 * Vitest orders files by cached duration, so a file can run right after any
 * other. Rows left behind by the previous file (for example team-assigned
 * leads) make the usual `delete from org_members` cleanup fail on the
 * assigned-work trigger. Start every file from empty tenant tables instead.
 */
async function resetTenantRows(): Promise<void> {
  const url = process.env.DATABASE_URL ?? '';
  if (!isTestDatabaseUrl(url)) return;
  const dbRequire = createRequire(require.resolve('@reeltor/db'));
  const postgres = dbRequire('postgres') as (
    url: string,
    options: Record<string, unknown>,
  ) => Sql;
  const sql = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    const [row] = await sql<{ dirty: boolean }>`
      select exists(select 1 from users) or exists(select 1 from organizations) as dirty
    `;
    if (row?.dirty) await sql`truncate table users, organizations cascade`;
  } catch {
    // Pure unit files must still run without Postgres; DB-backed files fail on
    // their own first query with a clearer error.
  } finally {
    await sql.end({ timeout: 1 });
  }
}

beforeAll(resetTenantRows);
afterAll(resetTenantRows);
