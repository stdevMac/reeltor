import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import postgres from 'postgres';
import { db } from './client';
import { listings, organizations, orgMembers, users } from './schema';
import { collectWorkspaceBackfillReport } from './workspace-backfill-report';

let sequence = 0;
const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];
const reportSql = postgres(process.env.DATABASE_URL!, { max: 1 });

afterAll(async () => {
  await reportSql.end({ timeout: 5 });
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(listings).where(inArray(listings.userId, createdUserIds));
  }
  if (createdOrgIds.length > 0) {
    await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));
  }
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  createdUserIds.length = 0;
  createdOrgIds.length = 0;
});

async function seedUser(label: string) {
  sequence += 1;
  const [user] = await db
    .insert(users)
    .values({
      email: `workspace-report-${label}-${Date.now()}-${sequence}@test.local`,
    })
    .returning();
  createdUserIds.push(user!.id);
  return user!;
}

describe('collectWorkspaceBackfillReport', () => {
  it('asks Postgres for aggregate counts instead of materializing source rows', async () => {
    const queries: string[] = [];
    const executor = {
      unsafe: async (query: string) => {
        queries.push(query);
        return [{
          tableName: 'listings',
          userId: 'aggregate-user',
          personal: 2,
          team: 3,
          conflicts: 0,
        }];
      },
    } as unknown as Parameters<typeof collectWorkspaceBackfillReport>[0];

    const report = await collectWorkspaceBackfillReport(executor);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/count\(\*\).*filter/si);
    expect(queries[0]).toMatch(/group by\s+table_name,\s*user_id/i);
    expect(report.listings.byUser['aggregate-user']).toEqual({ personal: 2, team: 3 });
  });

  it('reports owner rows as Team, non-owner member rows as Personal, and never mutates', async () => {
    const owner = await seedUser('owner');
    const member = await seedUser('member');
    const [organization] = await db
      .insert(organizations)
      .values({
        name: 'Workspace Report Test',
        slug: `workspace-report-${Date.now()}-${sequence}`,
        ownerUserId: owner.id,
      })
      .returning();
    createdOrgIds.push(organization!.id);
    await db.insert(orgMembers).values([
      {
        orgId: organization!.id,
        userId: owner.id,
        role: 'manager',
        status: 'active',
      },
      {
        orgId: organization!.id,
        userId: member.id,
        role: 'agent',
        status: 'active',
      },
    ]);
    const [ownerListing, memberListing] = await db
      .insert(listings)
      .values([
        {
          userId: owner.id,
          slug: `report-owner-${sequence}`,
          addressFull: 'Owner Personal Before Backfill',
        },
        {
          userId: member.id,
          slug: `report-member-${sequence}`,
          addressFull: 'Member Personal Remains Personal',
        },
      ])
      .returning();

    const report = await collectWorkspaceBackfillReport(reportSql);

    expect(report.listings.byUser[owner.id]).toEqual({ personal: 0, team: 1 });
    expect(report.listings.byUser[member.id]).toEqual({ personal: 1, team: 0 });

    const unchanged = await db
      .select({ id: listings.id, orgId: listings.orgId })
      .from(listings)
      .where(eq(listings.id, ownerListing!.id));
    expect(unchanged).toEqual([{ id: ownerListing!.id, orgId: null }]);
    expect(memberListing!.orgId).toBeNull();
  });
});
