import { createRequire } from 'node:module';

type SqlClient = {
  <T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  end: (opts?: { timeout?: number }) => Promise<void>;
};
type PostgresFactory = (url: string, options: { max: number }) => SqlClient;

const require = createRequire(import.meta.url);
const dbRequire = createRequire(require.resolve('@reeltor/db'));
const postgres = dbRequire('postgres') as PostgresFactory;

async function cleanupTestUsers(label: 'startup' | 'teardown') {
  const url = process.env.DATABASE_URL ?? '';
  const looksLikeTestDb = /\/(reeltor_test|test|.+_test|.+-test)(\?|$)/.test(url);
  if (!looksLikeTestDb) {
    // eslint-disable-next-line no-console
    console.warn(
      `[tests/global-setup] skipping ${label} cleanup because DATABASE_URL does not look like a test DB: ${url}`,
    );
    return;
  }

  const sql = postgres(url, { max: 1 });
  try {
    const deleted = await sql<{ id: string }[]>`
      delete from users
      where email like ${'%@test.local'}
      returning id
    `;
    if (deleted.length > 0) {
      // eslint-disable-next-line no-console
      console.log(
        `[tests/global-setup] ${label} cleaned up ${deleted.length} @test.local user(s)`,
      );
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[tests/global-setup] ${label} cleanup failed (non-fatal):`, err);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export default async function globalSetup() {
  process.env.DATABASE_URL ??=
    'postgres://reeltor:reeltor@localhost:5433/reeltor_test';

  await cleanupTestUsers('startup');

  return async () => {
    await cleanupTestUsers('teardown');
  };
}
