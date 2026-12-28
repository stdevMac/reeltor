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

  it('leaves neither chat able to renumber the merged lead', async () => {
    const originConversationId = '11111111-2222-3333-4444-555555555555';
    for (const id of [survivorId, mergedId]) {
      await db
        .update(leads)
        .set({ preferences: { originConversationId } })
        .where(eq(leads.id, id));
    }
    await mergeLeads({ survivorId, mergedId, actorUserId: userId });
    const [winner] = await db.select().from(leads).where(eq(leads.id, survivorId));
    expect(winner!.preferences.originConversationId).toBeUndefined();
  });

  it('keeps the notes the agent wrote on both leads', async () => {
    await db
      .update(leads)
      .set({ preferences: { agentNotes: 'Calls after 18h' } })
      .where(eq(leads.id, survivorId));
    await db
      .update(leads)
      .set({ preferences: { agentNotes: 'Has a dog' } })
      .where(eq(leads.id, mergedId));
    await mergeLeads({ survivorId, mergedId, actorUserId: userId });
    const [winner] = await db.select().from(leads).where(eq(leads.id, survivorId));
    expect(winner!.preferences.agentNotes).toBe('Calls after 18h\nHas a dog');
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

  it('wakes a sleeping lead and takes the further stage from an active duplicate', async () => {
    await db
      .update(leads)
      .set({ dormantAt: new Date(), stage: 'contacted' })
      .where(eq(leads.id, survivorId));
    await db.update(leads).set({ stage: 'offer' }).where(eq(leads.id, mergedId));
    await mergeLeads({ survivorId, mergedId, actorUserId: userId });
    const [winner] = await db.select().from(leads).where(eq(leads.id, survivorId));
    expect(winner).toMatchObject({ dormantAt: null, stage: 'offer' });
    const events = await db.select().from(leadEvents).where(eq(leadEvents.leadId, survivorId));
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(['woken', 'stage_change']));
  });

  it('leaves a lost lead lost, and an active one awake', async () => {
    await db.update(leads).set({ stage: 'lost' }).where(eq(leads.id, survivorId));
    await db
      .update(leads)
      .set({ stage: 'offer', dormantAt: new Date() })
      .where(eq(leads.id, mergedId));
    await mergeLeads({ survivorId, mergedId, actorUserId: userId });
    const [winner] = await db.select().from(leads).where(eq(leads.id, survivorId));
    expect(winner).toMatchObject({ dormantAt: null, stage: 'lost' });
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
