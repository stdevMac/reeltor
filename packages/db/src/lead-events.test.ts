import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from './client';
import { leadEvents, leads, users } from './schema';
import { listLeadEvents, recordLeadEvent } from './lead-events';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedLead(): Promise<{ userId: string; leadId: string }> {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  const [l] = await db
    .insert(leads)
    .values({ userId: u!.id, buyerJid: `54911${rnd()}@s.whatsapp.net`, preferences: {}, state: 'soft' })
    .returning();
  return { userId: u!.id, leadId: l!.id };
}

describe('lead events', () => {
  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(leadEvents);
  });

  it('records an agent note with an author and reads it back newest first', async () => {
    const { userId, leadId } = await seedLead();
    await recordLeadEvent({ leadId, kind: 'note', actorUserId: userId, body: 'Called, wants Palermo' });
    await recordLeadEvent({ leadId, kind: 'note', actorUserId: userId, body: 'Second note' });

    const rows = await listLeadEvents(leadId, 10);
    expect(rows.map((r) => r.body)).toEqual(['Second note', 'Called, wants Palermo']);
    expect(rows[0]!.actorUserId).toBe(userId);
    expect(rows[0]!.source).toBe('agent');
  });

  it('records a system event with no author and a structured payload', async () => {
    const { leadId } = await seedLead();
    await recordLeadEvent({
      leadId,
      kind: 'stage_change',
      source: 'ai',
      body: 'Moved to contacted because the buyer shared a budget.',
      data: { from: 'new', to: 'contacted' },
    });
    const [row] = await listLeadEvents(leadId, 1);
    expect(row!.actorUserId).toBeNull();
    expect(row!.source).toBe('ai');
    expect(row!.data).toEqual({ from: 'new', to: 'contacted' });
  });

  it('cascades away with its lead', async () => {
    const { leadId } = await seedLead();
    await recordLeadEvent({ leadId, kind: 'note', body: 'x' });
    await db.delete(leads);
    expect(await db.select().from(leadEvents)).toHaveLength(0);
  });
});
