import { afterEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  conversations,
  db,
  listings,
  organizations,
  orgMembers,
  users,
} from '@reeltor/db';
import { searchWorkspace } from './search';

const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];

function unique(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(conversations).where(inArray(conversations.userId, createdUserIds));
    await db.delete(listings).where(inArray(listings.userId, createdUserIds));
    await db.delete(orgMembers).where(inArray(orgMembers.userId, createdUserIds));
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

describe('searchWorkspace tenancy', () => {
  it('lets a manager search Team inventory without leaking same-user Personal rows', async () => {
    const marker = unique('scope-search');
    const [manager, agent] = await db
      .insert(users)
      .values([
        { email: `${unique('manager')}@test.local` },
        { email: `${unique('agent')}@test.local` },
      ])
      .returning();
    createdUserIds.push(manager!.id, agent!.id);
    const [org] = await db
      .insert(organizations)
      .values({ name: 'Search Team', slug: unique('search-team'), ownerUserId: manager!.id })
      .returning();
    createdOrgIds.push(org!.id);
    await db.insert(orgMembers).values([
      { orgId: org!.id, userId: manager!.id, role: 'manager', status: 'active' },
      { orgId: org!.id, userId: agent!.id, role: 'agent', status: 'active' },
    ]);
    await db.update(users).set({ activeOrgId: org!.id }).where(eq(users.id, manager!.id));

    const [teamListing] = await db.insert(listings).values({
      userId: agent!.id,
      orgId: org!.id,
      slug: unique('team-listing'),
      addressFull: `${marker} Team Address`,
    }).returning();
    await db.insert(listings).values({
      userId: manager!.id,
      orgId: null,
      slug: unique('personal-listing'),
      addressFull: `${marker} Personal Address`,
    });
    const [teamConversation] = await db.insert(conversations).values({
      userId: agent!.id,
      orgId: org!.id,
      buyerJid: `${unique('buyer')}@s.whatsapp.net`,
      buyerName: `${marker} Team Buyer`,
    }).returning();
    await db.insert(conversations).values({
      userId: manager!.id,
      orgId: null,
      buyerJid: `${unique('personal-buyer')}@s.whatsapp.net`,
      buyerName: `${marker} Personal Buyer`,
    });

    const hits = await searchWorkspace(manager!.id, marker, 10);
    expect(hits.map((hit) => hit.id)).toEqual(
      expect.arrayContaining([teamListing!.id, teamConversation!.id]),
    );
    expect(hits).toHaveLength(2);
  });
});
