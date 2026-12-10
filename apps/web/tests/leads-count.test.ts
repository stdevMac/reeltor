import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listings,
  messages,
  orgMembers,
  organizations,
  users,
} from '@reeltor/db';
import { countLeads, queryLeads } from '../src/lib/leads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('countLeads', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(leads);
  });

  it('excludes sample-listing leads exactly like queryLeads', async () => {
    const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    const userId = u!.id;
    const [sample] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `p-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'Sample 1',
        propertyType: 'apartment',
      })
      .returning();
    const [conv] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        listingId: sample!.id,
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .returning();
    await db.insert(leads).values({
      userId,
      conversationId: conv!.id,
      buyerJid: conv!.buyerJid,
      preferences: {},
      state: 'soft',
    });

    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows).toHaveLength(0);
    expect(await countLeads(userId)).toBe(0);
  });

  it('counts real leads', async () => {
    const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    await db.insert(leads).values({
      userId: u!.id,
      buyerJid: `54911${rnd()}@s.whatsapp.net`,
      preferences: {},
      state: 'soft',
    });
    expect(await countLeads(u!.id)).toBe(1);
  });
});
