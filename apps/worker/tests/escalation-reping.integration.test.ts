/** Reminders come in the agent's business hours only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const userId = randomUUID();
let dbm: typeof import('@reeltor/db');
let reping: typeof import('../src/escalation-reping.js');

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  reping = await import('../src/escalation-reping.js');
  const day = { start: '09:00', end: '18:00' };
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db.insert(dbm.agentProfile).values({
    userId,
    slug: `reping-${userId}`,
    displayName: 'Caro',
    personalWhatsappE164: '+5491155550002',
    timezone: 'UTC',
    businessHours: JSON.stringify({ mon: day, tue: day, wed: day, thu: day, fri: day }),
  });
  await dbm.db.insert(dbm.conversations).values({
    userId,
    buyerJid: `${randomUUID()}@s.whatsapp.net`,
    mode: 'awaiting_agent',
    lastEscalatedAt: new Date('2026-03-02T17:00:00Z'),
  });
});

afterAll(async () => {
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

it('waits for the morning', async () => {
  const deps = reping.makeDefaultEscalationRepingDeps({} as never, async () => {});
  const mine = async (at: string) =>
    (await deps.listStaleEscalations(new Date(at))).filter((t) => t.userId === userId);
  expect(await mine('2026-03-03T03:00:00Z')).toEqual([]);
  expect(await mine('2026-03-03T09:30:00Z')).toHaveLength(1);
});
