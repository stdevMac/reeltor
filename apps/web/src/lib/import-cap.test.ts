import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  countWorkspaceImportsInCycle,
  db,
  importCapWorkspaceFromScope,
  listingImports,
  organizations,
  orgMembers,
  resolveImportCycleStart,
  resolveWorkspaceScope,
  users,
  cycleStartFrom as sharedCycleStartFrom,
} from '@reeltor/db';
import {
  cycleStartFrom,
  importCapDecision,
  importCapState,
  importsUsedThisCycle,
} from './import-cap';

function rnd(): string { return Math.random().toString(36).slice(2); }
async function seedAgent(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

const seededOrgIds: string[] = [];
const seededOrgUserIds: string[] = [];

async function seedTeam(
  members: Array<{ userId: string; role: 'manager' | 'agent' }>,
): Promise<string> {
  const [org] = await db.insert(organizations).values({
    name: 'Import Cap Team',
    slug: `import-cap-${rnd()}`,
    ownerUserId: members[0]!.userId,
  }).returning({ id: organizations.id });
  if (!org) throw new Error('org seed failed');
  seededOrgIds.push(org.id);
  for (const m of members) {
    await db.insert(orgMembers).values({
      orgId: org.id, userId: m.userId, role: m.role, status: 'active',
    });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, m.userId));
    seededOrgUserIds.push(m.userId);
  }
  return org.id;
}

afterAll(async () => {
  await db.delete(listingImports);
  if (seededOrgIds.length === 0) return;
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(inArray(users.id, seededOrgUserIds));
  await db.delete(orgMembers).where(inArray(orgMembers.orgId, seededOrgIds));
  await db.delete(organizations).where(inArray(organizations.id, seededOrgIds));
  seededOrgIds.length = 0;
  seededOrgUserIds.length = 0;
});

describe('cycleStartFrom — window math', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  it('is the shared @reeltor/db implementation, not a local copy', () => {
    expect(cycleStartFrom).toBe(sharedCycleStartFrom);
  });
  it('monthly: subtracts one month from period end', () => {
    expect(cycleStartFrom(new Date('2026-06-20T00:00:00Z'), 'month', now).toISOString())
      .toBe('2026-05-20T00:00:00.000Z');
  });
  it('annual: subtracts one year from period end', () => {
    expect(cycleStartFrom(new Date('2026-06-20T00:00:00Z'), 'year', now).toISOString())
      .toBe('2025-06-20T00:00:00.000Z');
  });
  it('null period end: falls back to one month before now', () => {
    expect(cycleStartFrom(null, 'month', now).toISOString())
      .toBe('2026-05-15T12:00:00.000Z');
  });
});

describe('importCapDecision', () => {
  it('allows unlimited imports when cap is null', () => {
    expect(importCapDecision(999, null)).toEqual({ allowed: true, cap: null, used: 999 });
  });
  it('blocks at the cap and allows under the cap', () => {
    expect(importCapDecision(25, 25)).toEqual({ allowed: false, cap: 25, used: 25 });
    expect(importCapDecision(24, 25)).toEqual({ allowed: true, cap: 25, used: 24 });
    expect(importCapDecision(25, 100)).toEqual({ allowed: true, cap: 100, used: 25 });
  });
});

describe('importsUsedThisCycle — counter resets per cycle', () => {
  beforeEach(async () => {
    await db.delete(listingImports);
  });
  it('counts only imports created on/after the cycle start', async () => {
    const userId = await seedAgent();
    await db.insert(listingImports).values([
      { userId, sourceUrl: 'https://x/1', createdAt: new Date('2026-06-10T00:00:00Z') },
      { userId, sourceUrl: 'https://x/2', createdAt: new Date('2026-06-12T00:00:00Z') },
      { userId, sourceUrl: 'https://x/old', createdAt: new Date('2026-05-01T00:00:00Z') },
    ]);
    const cycleStart = new Date('2026-06-05T00:00:00Z');
    expect(await importsUsedThisCycle(userId, cycleStart)).toBe(2);
  });

  it('does not count terminal failed imports against the active cap', async () => {
    const userId = await seedAgent();
    await db.insert(listingImports).values([
      {
        userId,
        sourceUrl: 'https://x/ok',
        status: 'succeeded',
        createdAt: new Date('2026-06-10T00:00:00Z'),
      },
      {
        userId,
        sourceUrl: 'https://x/pending',
        status: 'pending',
        createdAt: new Date('2026-06-11T00:00:00Z'),
      },
      {
        userId,
        sourceUrl: 'https://x/failed',
        status: 'failed',
        error: 'scrape boom',
        createdAt: new Date('2026-06-12T00:00:00Z'),
      },
    ]);
    const cycleStart = new Date('2026-06-05T00:00:00Z');
    expect(await importsUsedThisCycle(userId, cycleStart)).toBe(2);
  });

  it('reads the same rows in the same window that fanOutImportBatch re-checks', async () => {
    const owner = await seedAgent();
    const member = await seedAgent();
    const orgId = await seedTeam([
      { userId: owner, role: 'manager' },
      { userId: member, role: 'agent' },
    ]);
    const recent = new Date();
    await db.insert(listingImports).values([
      { userId: owner, orgId, sourceUrl: 'https://x/o1', createdAt: recent },
      { userId: member, orgId, sourceUrl: 'https://x/m1', createdAt: recent },
    ]);

    const workspace = importCapWorkspaceFromScope(
      await resolveWorkspaceScope(member),
    );
    const shared = await countWorkspaceImportsInCycle(
      workspace,
      await resolveImportCycleStart(workspace),
    );

    expect(workspace).toEqual({ actorUserId: member, orgId });
    expect(shared).toBe(2);
    expect((await importCapState(member)).used).toBe(shared);
  });
});
