import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { leadEvents, leads, users } from './schema';
import {
  DORMANT_QUALIFIED_DAYS,
  DORMANT_QUALIFIED_WARN_DAYS,
  DORMANT_UNQUALIFIED_HOURS,
  claimDormantLeads,
  claimDormantWarnings,
  wakeLead,
} from './lead-dormancy';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}
const DAY = 24 * 60 * 60 * 1000;

async function seed(state: 'soft' | 'qualified', ageMs: number) {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  const at = new Date(Date.now() - ageMs);
  const [l] = await db
    .insert(leads)
    .values({
      userId: u!.id,
      buyerJid: `54911${rnd()}@s.whatsapp.net`,
      preferences: {},
      state,
      lastMessageAt: at,
      lastUpdatedAt: at,
    })
    .returning();
  return l!.id;
}

describe('lead dormancy', () => {
  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(leads);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(leadEvents);
  });

  it('sleeps a never-qualified enquiry after 72 hours with no warning', async () => {
    const leadId = await seed('soft', (DORMANT_UNQUALIFIED_HOURS + 1) * 60 * 60 * 1000);
    expect(await claimDormantWarnings(new Date())).toHaveLength(0);
    const slept = await claimDormantLeads(new Date());
    expect(slept.map((l) => l.id)).toContain(leadId);
  });

  it('leaves a merged lead out of both sweeps', async () => {
    const id = await seed('qualified', (DORMANT_QUALIFIED_DAYS + 1) * DAY);
    const survivorId = await seed('soft', 0);
    await db.update(leads).set({ mergedIntoLeadId: survivorId }).where(eq(leads.id, id));
    expect((await claimDormantWarnings(new Date())).map((l) => l.id)).not.toContain(id);
    expect((await claimDormantLeads(new Date())).map((l) => l.id)).not.toContain(id);
  });

  it('warns a qualified lead at day 25 and sleeps it at day 30', async () => {
    const warnId = await seed('qualified', (DORMANT_QUALIFIED_WARN_DAYS + 1) * DAY);
    const warned = await claimDormantWarnings(new Date());
    expect(warned.map((l) => l.id)).toContain(warnId);
    // Claiming is durable: a second sweep does not warn again.
    expect((await claimDormantWarnings(new Date())).map((l) => l.id)).not.toContain(warnId);

    const sleepId = await seed('qualified', (DORMANT_QUALIFIED_DAYS + 1) * DAY);
    const slept = await claimDormantLeads(new Date());
    expect(slept.map((l) => l.id)).toContain(sleepId);
  });

  it('does not sleep a qualified lead before day 30', async () => {
    await seed('qualified', (DORMANT_QUALIFIED_DAYS - 2) * DAY);
    expect(await claimDormantLeads(new Date())).toHaveLength(0);
  });

  it('never deletes: sleeping only sets a column and writes an event', async () => {
    const leadId = await seed('soft', (DORMANT_UNQUALIFIED_HOURS + 1) * 60 * 60 * 1000);
    await claimDormantLeads(new Date());
    const [row] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(row).toBeDefined();
    expect(row!.dormantAt).not.toBeNull();
    const [event] = await db.select().from(leadEvents);
    expect(event!.kind).toBe('dormant');
  });

  it('wakes a lead and clears both timers', async () => {
    const leadId = await seed('qualified', (DORMANT_QUALIFIED_DAYS + 1) * DAY);
    await claimDormantLeads(new Date());
    await wakeLead(leadId, 'reply');
    const [row] = await db.select().from(leads).where(eq(leads.id, leadId));
    expect(row!.dormantAt).toBeNull();
    expect(row!.dormantWarnedAt).toBeNull();
  });
});
