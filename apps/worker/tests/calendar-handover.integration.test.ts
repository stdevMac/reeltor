/** A visit handed to a colleague leaves one Google Calendar and enters the other. */
import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, expect, it, vi } from 'vitest';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();
process.env.WA_AUTH_ENCRYPTION_KEY = randomBytes(32).toString('base64');

const calls = vi.hoisted(() => [] as string[]);
vi.mock('@reeltor/scheduling/calendar', () => ({
  getCalendarProvider: () => ({
    upsertEvent: async (a: { calendarId: string }) => {
      calls.push(`put ${a.calendarId}`);
      return `event-${a.calendarId}`;
    },
    deleteEvent: async (a: { calendarId: string; externalEventId: string }) => {
      calls.push(`delete ${a.calendarId} ${a.externalEventId}`);
    },
  }),
}));

let dbm: typeof import('@reeltor/db');
let sync: typeof import('../src/calendar-sync.js')['runCalendarEventSync'];
beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ runCalendarEventSync: sync } = await import('../src/calendar-sync.js'));
});

it('moves the event with the visit, and a later cancellation clears it', async () => {
  const { sql } = await import('drizzle-orm');
  const agents = await dbm.db
    .insert(dbm.users)
    .values([1, 2].map(() => ({ email: `${randomUUID()}@test.local` })))
    .returning();
  const names = ['old', 'new'];
  await dbm.db.insert(dbm.agentCalendarConnections).values(
    agents.map((agent, n) => ({
      userId: agent.id,
      provider: 'google',
      externalCalendarId: names[n]!,
      writeEventsEnabled: true,
      accessTokenEncrypted: dbm.encryptSecret('at', process.env.WA_AUTH_ENCRYPTION_KEY!),
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
    })),
  );
  const startAt = new Date(Date.now() + 86_400_000);
  const [visit] = await dbm.db
    .insert(dbm.viewings)
    .values({
      userId: agents[0]!.id,
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: 'confirmed',
      source: 'public_page',
    })
    .returning();
  await sync(visit!.id);
  await dbm.db.execute(sql`UPDATE viewings SET user_id = ${agents[1]!.id} WHERE id = ${visit!.id}`);
  await sync(visit!.id);
  await dbm.db.execute(sql`UPDATE viewings SET status = 'cancelled' WHERE id = ${visit!.id}`);
  await sync(visit!.id);
  expect(calls).toEqual(['put old', 'put new', 'delete old event-old', 'delete new event-new']);
});
