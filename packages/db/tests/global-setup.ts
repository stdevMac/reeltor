import postgres from 'postgres';

async function cleanupTestUsers(label: 'startup' | 'teardown') {
  const url = process.env.DATABASE_URL ?? '';
  const looksLikeTestDb = /\/(reeltor_test|test|.+_test|.+-test)(\?|$)/.test(url);
  if (!looksLikeTestDb) {
    console.warn(
      `[packages/db/tests/global-setup] skipping ${label} cleanup because DATABASE_URL does not look like a test DB: ${url}`,
    );
    return;
  }

  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(`
      DELETE FROM marketing_events WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM viewings WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM leads WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM conversations WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM videos WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM marketing_posts WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM listings WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM listing_imports WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM marketing_brand_memory WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
      DELETE FROM marketing_generation_locks WHERE org_id IN (
        SELECT o.id FROM organizations o JOIN users u ON u.id = o.owner_user_id
        WHERE u.email LIKE '%@test.local'
      );
    `);
    await sql`
      delete from organizations
      where owner_user_id in (
        select id from users where email like ${'%@test.local'}
      )
    `;
    const deleted = await sql<{ id: string }[]>`
      delete from users
      where email like ${'%@test.local'}
      returning id
    `;
    if (deleted.length > 0) {
      console.log(
        `[packages/db/tests/global-setup] ${label} cleaned up ${deleted.length} @test.local user(s)`,
      );
    }
  } catch (err) {
    console.warn(
      `[packages/db/tests/global-setup] ${label} cleanup failed (non-fatal):`,
      err,
    );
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
