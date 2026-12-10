import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { mergeLeads } from './lead-merge';
import { leadEvents, leads, matchScores, listings, users } from './schema';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('mergeLeads', () => {
  let userId: string;
  let survivorId: string;
  let mergedId: string;
  let listingId: string;

  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(listings);
    await db.delete(users);

    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    userId = u!.id;

    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: `l-${rnd()}`,
        addressFull: '1 Test St',
        status: 'active',
      })
      .returning();
    listingId = listing!.id;

    const [survivor] = await db
      .insert(leads)
      .values({
        userId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: { neighborhoods: ['Palermo'], beds: 2 },
        state: 'qualified',
      })
      .returning();
    survivorId = survivor!.id;

    const [merged] = await db
      .insert(leads)
      .values({
        userId,
        buyerJid: `web:${rnd()}`,
        preferences: {
          phone: '+5491122223333',
          neighborhoods: ['Recoleta'],
          budgetMaxUsd: 300000,
        },
        state: 'soft',
      })
      .returning();
    mergedId = merged!.id;

    await db.insert(matchScores).values([
      { listingId, leadId: survivorId, score: 80 },
      { listingId, leadId: mergedId, score: 70 },
    ]);
    await db.insert(leadEvents).values({
      leadId: mergedId,
      kind: 'note',
      source: 'agent',
      body: 'Note on the duplicate',
    });
  });

  afterEach(async () => {
    await db.delete(matchScores);
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(listings);
  });

  it('tombstones the loser and keeps the survivor', async () => {
    await mergeLeads({
      survivorId,
      mergedId,
      actorUserId: userId,
    });
    const [loser] = await db.select().from(leads).where(eq(leads.id, mergedId));
    expect(loser!.mergedIntoLeadId).toBe(survivorId);
    expect(loser!.mergedAt).not.toBeNull();

    const [winner] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, survivorId));
    // Survivor wins on beds; merged neighborhoods and budget are kept.
    expect(winner!.preferences.beds).toBe(2);
    expect(winner!.preferences.neighborhoods).toEqual(
      expect.arrayContaining(['Palermo', 'Recoleta']),
    );
    expect(winner!.preferences.budgetMaxUsd).toBe(300000);
    expect(winner!.state).toBe('qualified');
  });

  it('moves events and dedupes match scores onto the survivor', async () => {
    await mergeLeads({
      survivorId,
      mergedId,
      actorUserId: userId,
    });
    const events = await db
      .select()
      .from(leadEvents)
      .where(eq(leadEvents.leadId, survivorId));
    expect(events.some((e) => e.body === 'Note on the duplicate')).toBe(true);
    expect(events.some((e) => e.kind === 'merge')).toBe(true);

    const scores = await db
      .select()
      .from(matchScores)
      .where(eq(matchScores.leadId, survivorId));
    expect(scores).toHaveLength(1);
    expect(scores[0]!.score).toBe(80);

    const loserScores = await db
      .select()
      .from(matchScores)
      .where(eq(matchScores.leadId, mergedId));
    expect(loserScores).toHaveLength(0);
  });

  it('refuses a cross-workspace merge', async () => {
    const [other] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    const [otherLead] = await db
      .insert(leads)
      .values({
        userId: other!.id,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: {},
        state: 'soft',
      })
      .returning();
    await expect(
      mergeLeads({
        survivorId,
        mergedId: otherLead!.id,
        actorUserId: userId,
      }),
    ).rejects.toThrow('cross_workspace_merge');
  });
});
