import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/client';
import { conversations, messages, users, viewings } from '../src/schema';
import { loadFirstResponseSamples, loadHandledWithoutYou } from '../src/value-proof';

const BA = 'America/Argentina/Buenos_Aires';
const HOURS = { mon: { start: '09:00', end: '18:00' } };

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

async function seedThread(userId: string, createdAt: Date): Promise<string> {
  const [c] = await db
    .insert(conversations)
    .values({ userId, buyerJid: `549${Math.random().toString().slice(2, 12)}@s.whatsapp.net`, createdAt, lastMessageAt: createdAt })
    .returning();
  if (!c) throw new Error('conv seed failed');
  return c.id;
}

async function msg(
  conversationId: string,
  direction: 'in' | 'out',
  createdAt: Date,
  aiMeta: Record<string, unknown> | null = null,
): Promise<void> {
  await db.insert(messages).values({ conversationId, direction, bodyText: 'x', aiMeta, createdAt });
}

describe('loadFirstResponseSamples', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(viewings);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('measures the first reply per thread and labels it ai or human', async () => {
    const userId = await seedUser();
    const t0 = new Date('2026-07-20T12:00:00Z');
    const aiThread = await seedThread(userId, t0);
    await msg(aiThread, 'in', t0);
    await msg(aiThread, 'out', new Date(t0.getTime() + 2000), { source: 'ai_assist' });
    const humanThread = await seedThread(userId, t0);
    await msg(humanThread, 'in', t0);
    await msg(humanThread, 'out', new Date(t0.getTime() + 3_600_000), null);

    const samples = await loadFirstResponseSamples(userId, {
      since: new Date('2026-07-01T00:00:00Z'),
    });
    expect(samples).toHaveLength(2);
    expect(samples.find((s) => s.by === 'ai')?.seconds).toBe(2);
    expect(samples.find((s) => s.by === 'human')?.seconds).toBe(3600);
  });

  it('skips threads whose first outbound precedes the buyer (agent-initiated)', async () => {
    const userId = await seedUser();
    const t0 = new Date('2026-07-20T12:00:00Z');
    const c = await seedThread(userId, t0);
    await msg(c, 'out', t0, null);
    await msg(c, 'in', new Date(t0.getTime() + 60_000));
    expect(await loadFirstResponseSamples(userId, { since: new Date('2026-07-01T00:00:00Z') })).toEqual([]);
  });
});

describe('loadHandledWithoutYou', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(viewings);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('does not take what went out on its own for a reply by hand', async () => {
    const userId = await seedUser();
    const t0 = new Date('2026-07-20T12:00:00Z');
    const c = await seedThread(userId, t0);
    await msg(c, 'in', t0);
    await msg(c, 'out', new Date(t0.getTime() + 1000), { source: 'ai_assist' });
    await msg(c, 'out', new Date(t0.getTime() + 2000), {
      source: 'viewing_notification',
      deliveryState: 'accepted',
    });
    await msg(c, 'out', new Date(t0.getTime() + 3000), {
      source: 'manual_agent',
      deliveryState: 'failed',
    });
    const stats = await loadHandledWithoutYou(userId, {
      since: t0,
      until: new Date('2026-07-27T00:00:00Z'),
      timezone: BA,
      businessHours: HOURS,
    });
    expect(stats.resolvedWithoutAgent).toBe(1);
  });

  it('counts enquiries, agent-free threads, off-hours AI replies and viewings', async () => {
    const userId = await seedUser();
    const since = new Date('2026-07-20T00:00:00Z');
    const until = new Date('2026-07-27T00:00:00Z');
    const t0 = new Date('2026-07-20T12:00:00Z'); // Mon 09:00 BA, inside hours

    const autoThread = await seedThread(userId, t0);
    await msg(autoThread, 'in', t0);
    await msg(autoThread, 'out', new Date('2026-07-21T04:00:00Z'), { source: 'ai_assist' }); // Tue 01:00 BA, off-hours

    const touchedThread = await seedThread(userId, t0);
    await msg(touchedThread, 'in', t0);
    await msg(touchedThread, 'out', new Date(t0.getTime() + 1000), null); // the agent typed

    // Passed on to the agent, who has not answered.
    const waiting = await seedThread(userId, t0);
    await msg(waiting, 'in', t0);
    await msg(waiting, 'out', new Date(t0.getTime() + 1000), { source: 'ai_assist' });
    await db.update(conversations).set({ mode: 'awaiting_agent' }).where(eq(conversations.id, waiting));
    // Nobody answered at all.
    await msg(await seedThread(userId, t0), 'in', t0);

    for (const [i, status] of (['confirmed', 'completed', 'declined', 'expired', 'cancelled', 'pending'] as const).entries()) {
      await db.insert(viewings).values({
        userId,
        conversationId: autoThread,
        startAt: new Date(`2026-07-25T1${i}:00:00Z`),
        endAt: new Date(`2026-07-25T1${i}:30:00Z`),
        status,
        source: 'whatsapp_ai',
        createdAt: new Date('2026-07-22T10:00:00Z'),
      });
    }

    const stats = await loadHandledWithoutYou(userId, {
      since,
      until,
      timezone: BA,
      businessHours: HOURS,
    });
    expect(stats.enquiries).toBe(4);
    expect(stats.resolvedWithoutAgent).toBe(1);
    expect(stats.answeredOffHours).toBe(1);
    expect(stats.viewingsBooked).toBe(2);
  });
});
