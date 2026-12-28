import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/client';
import { conversations, leads, messages, users, viewings } from '../src/schema';
import { conversionPct, loadAgentReport, noShowPct } from '../src/agent-report';

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

const SINCE = new Date('2026-07-01T00:00:00Z');
const UNTIL = new Date('2026-08-01T00:00:00Z');
const T0 = new Date('2026-07-10T12:00:00Z');

describe('conversionPct and noShowPct', () => {
  it('are whole percentages and null on an empty sample', () => {
    expect(conversionPct(3, 12)).toBe(25);
    expect(conversionPct(0, 0)).toBeNull();
    expect(noShowPct({ attended: 6, noShow: 2 })).toBe(25);
    expect(noShowPct({ attended: 0, noShow: 0 })).toBeNull();
  });
});

describe('loadAgentReport', () => {
  beforeEach(async () => {
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('splits leads by channel, converts to viewings and rates no-shows', async () => {
    const userId = await seedUser();
    const mkConv = async (channel: string, source?: string) => {
      const [c] = await db
        .insert(conversations)
        .values({
          userId,
          channel,
          buyerJid: `549${Math.random().toString().slice(2, 12)}@s.whatsapp.net`,
          createdAt: T0,
          lastMessageAt: T0,
        })
        .returning();
      if (!c) throw new Error('conv seed failed');
      await db.insert(leads).values({ userId, conversationId: c.id, buyerJid: c.buyerJid, preferences: source ? { source } : {}, createdAt: T0 });
      return c.id;
    };
    const waConv = await mkConv('whatsapp');
    await mkConv('whatsapp');
    // The public booking form keys its thread to a phone number.
    await mkConv('whatsapp', 'viewing_request');
    // A duplicate the agent merged is not another lead.
    const [kept] = await db.select().from(leads);
    await db.insert(leads).values({
      userId,
      conversationId: waConv,
      buyerJid: 'merged@s.whatsapp.net',
      mergedIntoLeadId: kept!.id,
      createdAt: T0,
    });

    await db.insert(messages).values({ conversationId: waConv, direction: 'in', bodyText: 'hola', createdAt: T0 });
    await db.insert(messages).values({
      conversationId: waConv,
      direction: 'out',
      bodyText: 'hola!',
      aiMeta: { source: 'ai_assist' },
      createdAt: new Date(T0.getTime() + 3000),
    });

    await db.insert(viewings).values([
      {
        userId,
        conversationId: waConv,
        startAt: new Date('2026-07-12T15:00:00Z'),
        endAt: new Date('2026-07-12T16:00:00Z'),
        status: 'completed',
        source: 'whatsapp_ai',
        outcome: 'attended',
        createdAt: new Date('2026-07-11T10:00:00Z'),
      },
      {
        userId,
        conversationId: waConv,
        startAt: new Date('2026-07-14T15:00:00Z'),
        endAt: new Date('2026-07-14T16:00:00Z'),
        status: 'completed',
        source: 'whatsapp_ai',
        outcome: 'no_show',
        createdAt: new Date('2026-07-13T10:00:00Z'),
      },
    ]);

    const report = await loadAgentReport(userId, { since: SINCE, until: UNTIL });
    expect(report.leadsTotal).toBe(3);
    expect(report.leadsBySource).toEqual([
      { source: 'whatsapp', leads: 2 },
      { source: 'web', leads: 1 },
    ]);
    expect(report.viewingsBooked).toBe(2);
    // One lead of three booked, twice.
    expect(report.leadsWithViewing).toBe(1);
    expect(report.leadToViewingPct).toBe(33);
    expect(report.viewingsWithOutcome).toBe(2);
    expect(report.noShowRatePct).toBe(50);
    expect(report.firstResponse.aiMedianSeconds).toBe(3);
  });

  it('returns an honest empty report rather than zeros that look like failure', async () => {
    const userId = await seedUser();
    const report = await loadAgentReport(userId, { since: SINCE, until: UNTIL });
    expect(report.leadsTotal).toBe(0);
    expect(report.leadsBySource).toEqual([]);
    expect(report.leadToViewingPct).toBeNull();
    expect(report.noShowRatePct).toBeNull();
    expect(report.firstResponse.sampleSize).toBe(0);
  });
});
