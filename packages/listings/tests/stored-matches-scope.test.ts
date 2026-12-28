import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createOrganization,
  db,
  leads,
  listings,
  matchScores,
  orgMembers,
  users,
} from '@reeltor/db';
import { getStoredMatchesForListing } from '../src/matching';

// Every other read in the lead domain carries a tenancy predicate.
// getStoredMatchesForListing filtered on match_scores.listing_id alone and
// returned FULL buyer rows, so it trusted whoever called it. The reachable
// leak is intra-Team: match_scores only requires both parents to share a
// workspace (workspace_scope_is_same treats one org as one scope), so a match
// row legitimately pairs one agent's listing with another agent's lead once a
// lead is reassigned. An agent opening that listing then read a buyer record
// assigned to a teammate. The query must scope itself: agents see only their
// own leads, managers see the org's.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('user seed failed');
  return u.id;
}

async function seedListing(
  userId: string,
  orgId: string | null,
): Promise<string> {
  const [listing] = await db
    .insert(listings)
    .values({
      userId,
      orgId,
      slug: `listing-${rnd()}`,
      addressFull: 'Calle 1',
      status: 'active',
      isPublished: true,
      market: 'AR',
      priceCents: 120_000,
      currency: 'USD',
      beds: 1,
      baths: 1,
      m2: 62,
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');
  return listing.id;
}

async function seedLead(userId: string, orgId: string | null): Promise<string> {
  const [lead] = await db
    .insert(leads)
    .values({
      userId,
      orgId,
      buyerJid: `54911${rnd().slice(0, 7)}@s.whatsapp.net`,
      state: 'soft',
      preferences: {},
    })
    .returning();
  if (!lead) throw new Error('lead seed failed');
  return lead.id;
}

async function seedMatch(listingId: string, leadId: string, score: number) {
  await db.insert(matchScores).values({
    listingId,
    leadId,
    score,
    reasoning: { total: score },
    computedAt: new Date(),
  });
}

describe('getStoredMatchesForListing tenant scope', () => {
  const created: string[] = [];

  afterEach(async () => {
    // Cascade: deleting the user removes its org, listings and leads, plus
    // their match_scores rows, via ON DELETE CASCADE.
    for (const userId of created.splice(0)) {
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it('never returns a teammate lead to an agent member', async () => {
    const owner = await seedUser();
    const agentA = await seedUser();
    const agentB = await seedUser();
    created.push(agentA, agentB, owner);

    const { org } = await createOrganization({
      ownerUserId: owner,
      name: `Scope Team ${rnd()}`,
    });
    for (const memberId of [agentA, agentB]) {
      await db
        .insert(orgMembers)
        .values({ orgId: org.id, userId: memberId, role: 'agent' });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, memberId));
    }

    const listingId = await seedListing(agentA, org.id);
    const ownLeadId = await seedLead(agentA, org.id);
    const teammateLeadId = await seedLead(agentB, org.id);
    await seedMatch(listingId, ownLeadId, 61);
    await seedMatch(listingId, teammateLeadId, 92);

    const rows = await getStoredMatchesForListing(agentA, listingId, 5);
    expect(rows.map((r) => r.lead.id)).toEqual([ownLeadId]);
  });

  it('shows a manager only the buyers they can write to', async () => {
    const owner = await seedUser();
    const agentB = await seedUser();
    created.push(agentB, owner);

    const { org } = await createOrganization({
      ownerUserId: owner,
      name: `Scope Team ${rnd()}`,
    });
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: agentB, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agentB));

    const listingId = await seedListing(owner, org.id);
    const teammateLeadId = await seedLead(agentB, org.id);
    await seedMatch(listingId, teammateLeadId, 92);
    const ownLeadId = await seedLead(owner, org.id);
    await seedMatch(listingId, ownLeadId, 61);

    const rows = await getStoredMatchesForListing(owner, listingId, 5);
    expect(rows.map((r) => r.lead.id)).toEqual([ownLeadId]);
  });

  it('still returns a Personal workspace own leads', async () => {
    const mine = await seedUser();
    created.push(mine);

    const listingId = await seedListing(mine, null);
    const ownLeadId = await seedLead(mine, null);
    await seedMatch(listingId, ownLeadId, 71);

    const rows = await getStoredMatchesForListing(mine, listingId, 5);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.lead.id).toBe(ownLeadId);
    expect(rows[0]!.score).toBe(71);
  });
});
