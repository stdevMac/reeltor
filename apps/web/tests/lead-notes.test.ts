import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, leadEvents, leads, mergeLeads, users } from '@reeltor/db';
import { deleteLead } from '../src/lib/leads';
import { addLeadNote, loadLeadTimeline } from '../src/lib/lead-timeline';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('lead notes', () => {
  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(leadEvents);
  });

  async function seed(agentNotes?: string) {
    const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    const [l] = await db
      .insert(leads)
      .values({
        userId: u!.id,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: agentNotes ? { agentNotes } : {},
        state: 'soft',
      })
      .returning();
    return { userId: u!.id, leadId: l!.id };
  }

  it('appends a note authored by the agent', async () => {
    const { userId, leadId } = await seed();
    await addLeadNote(userId, leadId, 'Prefers ground floor');
    const timeline = await loadLeadTimeline(userId, leadId);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]!.body).toBe('Prefers ground floor');
    expect(timeline[0]!.actorUserId).toBe(userId);
  });

  it('adopts the legacy agentNotes blob once, without destroying it', async () => {
    const { userId, leadId } = await seed('Legacy context from the old field');
    await addLeadNote(userId, leadId, 'New note');
    await addLeadNote(userId, leadId, 'Another note');

    const timeline = await loadLeadTimeline(userId, leadId);
    const bodies = timeline.map((e) => e.body);
    expect(bodies).toContain('Legacy context from the old field');
    expect(bodies.filter((b) => b === 'Legacy context from the old field')).toHaveLength(1);

    const [row] = await db.select().from(leads);
    expect(row!.preferences.agentNotes).toBe('Legacy context from the old field');
  });

  it('rejects a note for a lead in another workspace', async () => {
    const { leadId } = await seed();
    const [other] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    await expect(addLeadNote(other!.id, leadId, 'nope')).rejects.toThrow('lead_not_found');
  });

  it('ignores an empty note', async () => {
    const { userId, leadId } = await seed();
    await addLeadNote(userId, leadId, '   ');
    expect(await loadLeadTimeline(userId, leadId)).toHaveLength(0);
  });

  it('deletes the merged duplicates together with the lead', async () => {
    const { userId, leadId } = await seed();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const [dup] = await db
        .insert(leads)
        .values({ userId, buyerJid: `web:${rnd()}`, preferences: {}, state: 'soft' })
        .returning();
      ids.push(dup!.id);
    }
    await mergeLeads({ survivorId: ids[0]!, mergedId: ids[1]!, actorUserId: userId });
    await mergeLeads({ survivorId: leadId, mergedId: ids[0]!, actorUserId: userId });
    const [other] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    await deleteLead(other!.id, leadId);
    expect(await db.select().from(leads)).toHaveLength(3);
    await deleteLead(userId, leadId);
    expect(await db.select().from(leads)).toHaveLength(0);
  });
});
