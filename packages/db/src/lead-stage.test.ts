import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { leadEvents, leads, users } from './schema';
import { LEAD_STAGES, advanceLeadStage, setLeadStage } from './lead-stage';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedLead() {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  const [l] = await db
    .insert(leads)
    .values({ userId: u!.id, buyerJid: `54911${rnd()}@s.whatsapp.net`, preferences: {}, state: 'soft' })
    .returning();
  return { userId: u!.id, leadId: l!.id };
}

describe('lead stage', () => {
  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(leadEvents);
  });

  it('starts every lead at new', async () => {
    const { leadId } = await seedLead();
    const [row] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(row!.stage).toBe('new');
    expect(LEAD_STAGES[0]).toBe('new');
  });

  it('advances forward and writes a reason on the timeline', async () => {
    const { leadId } = await seedLead();
    const moved = await advanceLeadStage({
      leadId,
      toStage: 'contacted',
      reason: 'The buyer shared a budget and a neighborhood.',
      source: 'ai',
    });
    expect(moved).toBe(true);
    const [event] = await db.select().from(leadEvents);
    expect(event!.kind).toBe('stage_change');
    expect(event!.source).toBe('ai');
    expect(event!.body).toBe('The buyer shared a budget and a neighborhood.');
    expect(event!.data).toEqual({ from: 'new', to: 'contacted' });
  });

  it('never moves backwards automatically and writes nothing when it does not move', async () => {
    const { leadId } = await seedLead();
    await advanceLeadStage({ leadId, toStage: 'offer', reason: 'r', source: 'ai' });
    const moved = await advanceLeadStage({ leadId, toStage: 'contacted', reason: 'r', source: 'ai' });
    expect(moved).toBe(false);
    expect(await db.select().from(leadEvents)).toHaveLength(1);
  });

  it('is idempotent when re-applied to the same stage', async () => {
    const { leadId } = await seedLead();
    await advanceLeadStage({ leadId, toStage: 'contacted', reason: 'r', source: 'ai' });
    await advanceLeadStage({ leadId, toStage: 'contacted', reason: 'r', source: 'ai' });
    expect(await db.select().from(leadEvents)).toHaveLength(1);
  });

  it('never auto-advances out of a terminal stage a human set', async () => {
    const { userId, leadId } = await seedLead();
    await setLeadStage({ leadId, toStage: 'lost', reason: 'Bought elsewhere', actorUserId: userId });
    const moved = await advanceLeadStage({ leadId, toStage: 'viewing_scheduled', reason: 'r', source: 'ai' });
    expect(moved).toBe(false);
  });

  it('lets a human move a lead anywhere, including backwards, with a reason', async () => {
    const { userId, leadId } = await seedLead();
    await advanceLeadStage({ leadId, toStage: 'offer', reason: 'r', source: 'ai' });
    const moved = await setLeadStage({
      leadId,
      toStage: 'contacted',
      reason: 'Offer withdrawn, back to follow up',
      actorUserId: userId,
    });
    expect(moved).toBe(true);
    const [row] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(row!.stage).toBe('contacted');
  });
});
