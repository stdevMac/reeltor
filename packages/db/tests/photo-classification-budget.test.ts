import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import {
  organizations,
  orgMembers,
  photoClassificationUsage,
  users,
} from '../src/schema';
import {
  DEFAULT_PHOTO_CLASSIFICATION_MONTHLY_CAP,
  classificationCapForWorkspace,
  reserveClassifications,
} from '../src/photo-classification-budget';

const seededUserIds: string[] = [];
const seededOrgIds: string[] = [];

async function seedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@class-budget.test` })
    .returning();
  if (!u) throw new Error('seed failed');
  seededUserIds.push(u.id);
  return u;
}

async function seedOrgFor(ownerUserId: string): Promise<string> {
  const [org] = await db
    .insert(organizations)
    .values({
      name: 'Budget Team',
      slug: `budget-${Math.random().toString(36).slice(2)}`,
      ownerUserId,
    })
    .returning();
  if (!org) throw new Error('org seed failed');
  seededOrgIds.push(org.id);
  await db.insert(orgMembers).values({
    orgId: org.id,
    userId: ownerUserId,
    role: 'manager',
    status: 'active',
  });
  return org.id;
}

afterEach(async () => {
  if (seededUserIds.length > 0) {
    for (const id of seededUserIds) {
      await db
        .delete(photoClassificationUsage)
        .where(eq(photoClassificationUsage.userId, id));
    }
  }
  if (seededOrgIds.length > 0) {
    await db.delete(orgMembers);
    for (const id of seededOrgIds.splice(0)) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
  }
  for (const id of seededUserIds.splice(0)) {
    await db.delete(users).where(eq(users.id, id));
  }
});

describe('classificationCapForWorkspace', () => {
  it('defaults to DEFAULT_PHOTO_CLASSIFICATION_MONTHLY_CAP', () => {
    expect(DEFAULT_PHOTO_CLASSIFICATION_MONTHLY_CAP).toBe(3000);
    expect(classificationCapForWorkspace()).toBe(3000);
  });
});

describe('reserveClassifications', () => {
  it('grants the full request under the cap and accumulates', async () => {
    const user = await seedUser();
    const first = await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 10,
        cap: 750,
      }),
    );
    expect(first).toEqual({ granted: 10, used: 10, cap: 750 });
    const second = await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 5,
        cap: 750,
      }),
    );
    expect(second).toEqual({ granted: 5, used: 15, cap: 750 });
  });

  it('grants only the remainder at the boundary', async () => {
    const user = await seedUser();
    await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 748,
        cap: 750,
      }),
    );
    const partial = await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 30,
        cap: 750,
      }),
    );
    expect(partial).toEqual({ granted: 2, used: 750, cap: 750 });
  });

  it('grants zero once exhausted', async () => {
    const user = await seedUser();
    await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 750,
        cap: 750,
      }),
    );
    const none = await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 1,
        cap: 750,
      }),
    );
    expect(none.granted).toBe(0);
  });

  it('keeps a team pool separate from the member personal pool', async () => {
    const user = await seedUser();
    const orgId = await seedOrgFor(user.id);
    await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId: null,
        count: 100,
        cap: 750,
      }),
    );
    const team = await db.transaction((tx) =>
      reserveClassifications(tx, {
        userId: user.id,
        orgId,
        count: 10,
        cap: 3000,
      }),
    );
    expect(team.used).toBe(10);
  });
});
