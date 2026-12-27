import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  db,
  leads,
  listings,
  matchScores,
  users,
  videos,
} from '@reeltor/db';
import {
  getStoredMatchListingsForLead,
  rankLeadsForListing,
  rankListingsForLead,
} from '../src/matching';

// Regression for the lead-detail / matches-page 500. getStoredMatchListingsForLead
// runs a per-listing "latest ready video" query. A refactor (ee81c87) rewrote it
// to raw SQL using `WHERE listing_id = ANY(${ids})`; under postgres-js that binds
// a JS array as a malformed array literal (PG 22P02), throwing as soon as the
// lead has ANY stored match (ids non-empty) — which is exactly the lead-detail
// flow (rank → persist → re-read with matches present). This test seeds a lead
// with a stored match + a ready video and asserts the call returns the match and
// its video slug WITHOUT throwing.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('getStoredMatchListingsForLead — video slug join', () => {
  const created: string[] = [];

  afterEach(async () => {
    // Cascade: deleting the user removes listings/leads/conversations and
    // their match_scores/videos via ON DELETE CASCADE.
    for (const userId of created.splice(0)) {
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it('returns the match with the latest ready video slug (no malformed-array crash)', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    if (!u) throw new Error('seed failed');
    created.push(u.id);

    await db.insert(agentProfile).values({
      userId: u.id,
      slug: `agent-${rnd()}`,
      displayName: 'Demo',
      languages: ['es-AR'],
    });

    const [listing] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: `listing-${rnd()}`,
        addressFull: 'Test 100',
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

    const [lead] = await db
      .insert(leads)
      .values({
        userId: u.id,
        buyerJid: `54911${rnd().slice(0, 7)}@s.whatsapp.net`,
        state: 'soft',
        preferences: {},
      })
      .returning();
    if (!lead) throw new Error('lead seed failed');

    await db.insert(matchScores).values({
      listingId: listing.id,
      leadId: lead.id,
      score: 50,
      reasoning: { total: 50 },
    });

    const slug = `vid-${rnd()}`;
    await db.insert(videos).values({
      userId: u.id,
      listingId: listing.id,
      inputType: 'url',
      status: 'ready',
      publicSlug: slug,
    });

    const rows = await getStoredMatchListingsForLead(u.id, lead.id, 5);

    expect(rows).toHaveLength(1);
    expect(rows[0]!.listingId).toBe(listing.id);
    expect(rows[0]!.videoSlug).toBe(slug);
  });
});

// M16: onboarding seeds exactly one `is_sample` listing per user so the
// dashboard is never empty; drafts are in-progress and not yet published.
// Neither must surface as a buyer match. rankListingsForLead and
// getStoredMatchListingsForLead must exclude samples, drafts, and unpublished
// listings.
describe('rankListingsForLead / getStoredMatchListingsForLead — exclude samples & drafts', () => {
  const created: string[] = [];

  afterEach(async () => {
    for (const userId of created.splice(0)) {
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it('returns only the active listing, never the sample or draft', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    if (!u) throw new Error('seed failed');
    created.push(u.id);

    await db.insert(agentProfile).values({
      userId: u.id,
      slug: `agent-${rnd()}`,
      displayName: 'Demo',
      languages: ['es-AR'],
    });

    const base = {
      userId: u.id,
      market: 'AR' as const,
      priceCents: 120_000,
      currency: 'USD',
      beds: 1,
      baths: 1,
      m2: 62,
    };

    const [active] = await db
      .insert(listings)
      .values({
        ...base,
        slug: `active-${rnd()}`,
        addressFull: 'Active 100',
        status: 'active',
        isPublished: true,
        isSample: false,
      })
      .returning();
    if (!active) throw new Error('active seed failed');

    const [sample] = await db
      .insert(listings)
      .values({
        ...base,
        slug: `sample-${rnd()}`,
        addressFull: 'Sample 100',
        status: 'active',
        isPublished: true,
        isSample: true,
      })
      .returning();
    if (!sample) throw new Error('sample seed failed');

    const [draft] = await db
      .insert(listings)
      .values({
        ...base,
        slug: `draft-${rnd()}`,
        addressFull: 'Draft 100',
        status: 'draft',
        isPublished: true,
        isSample: false,
      })
      .returning();
    if (!draft) throw new Error('draft seed failed');

    const [lead] = await db
      .insert(leads)
      .values({
        userId: u.id,
        buyerJid: `54911${rnd().slice(0, 7)}@s.whatsapp.net`,
        state: 'soft',
        preferences: {},
      })
      .returning();
    if (!lead) throw new Error('lead seed failed');

    // Fresh leads always score > 0 (recency + qualified base), so all three
    // listings would rank — and persist a match_score — without the filter.
    const ranked = await rankListingsForLead(u.id, lead);
    expect(ranked).toHaveLength(1);

    // rankListingsForLead persists scores; only the active listing must have one.
    const persisted = await db
      .select({ listingId: matchScores.listingId })
      .from(matchScores)
      .where(eq(matchScores.leadId, lead.id));
    const persistedIds = persisted.map((r) => r.listingId);
    expect(persistedIds).toContain(active.id);
    expect(persistedIds).not.toContain(sample.id);
    expect(persistedIds).not.toContain(draft.id);

    // The display-shaped read must mirror the same exclusion. (Pre-seed a
    // stored match for sample + draft so this exercises the read-side filter
    // independently of the persistence-side filter above.)
    await db.insert(matchScores).values([
      { listingId: sample.id, leadId: lead.id, score: 50, reasoning: { total: 50 } },
      { listingId: draft.id, leadId: lead.id, score: 50, reasoning: { total: 50 } },
    ]);
    const stored = await getStoredMatchListingsForLead(u.id, lead.id, 5);
    const storedIds = stored.map((r) => r.listingId);
    expect(storedIds).toContain(active.id);
    expect(storedIds).not.toContain(sample.id);
    expect(storedIds).not.toContain(draft.id);
  });
});

describe('rankLeadsForListing refreshes scores that fall out of the top N', () => {
  it('does not leave a stale high score on a buyer who no longer matches', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    try {
      const [listing] = await db
        .insert(listings)
        .values({
          userId: u!.id,
          slug: `stale-${rnd()}`,
          addressFull: 'Test 100',
          priceCents: 100_000_00,
          currency: 'USD',
        })
        .returning();
      const seedLead = async (budgetMaxUsd: number) => {
        const [row] = await db
          .insert(leads)
          .values({
            userId: u!.id,
            buyerJid: `54911${rnd().slice(0, 7)}@s.whatsapp.net`,
            state: 'soft',
            preferences: { budgetMinUsd: budgetMaxUsd * 0.8, budgetMaxUsd },
          })
          .returning();
        return row!;
      };
      const cheap = await seedLead(110_000);
      const rich = await seedLead(420_000);
      await rankLeadsForListing(u!.id, listing!, { limit: 1 });
      const ranked = await rankLeadsForListing(
        u!.id,
        { ...listing!, priceCents: 400_000_00 },
        { limit: 1 },
      );
      expect(ranked.map((r) => r.lead.id)).toEqual([rich.id]);
      const rows = await db
        .select({ leadId: matchScores.leadId, score: matchScores.score })
        .from(matchScores)
        .where(eq(matchScores.listingId, listing!.id));
      const by = new Map(rows.map((r) => [r.leadId, r.score]));
      expect(by.get(cheap.id)!).toBeLessThan(by.get(rich.id)!);
    } finally {
      await db.delete(users).where(eq(users.id, u!.id));
    }
  });
});
