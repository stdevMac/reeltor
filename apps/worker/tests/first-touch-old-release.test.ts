/** A first message sent by v1.4 must not go out again after the upgrade. */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, expect, it, vi } from 'vitest';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let reserve: typeof import('../src/messaging/first-touch-billing.js')['reserveFirstTouchCredit'];

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ reserveFirstTouchCredit: reserve } = await import('../src/messaging/first-touch-billing.js'));
});

it('recognises the old key for the same listing only', async () => {
  const [user] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  const buyerJid = `${Date.now()}@s.whatsapp.net`;
  const [conversation] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId: user!.id, buyerJid })
    .returning();
  const conversationId = conversation!.id;
  const [sent, other] = [randomUUID(), randomUUID()];
  await dbm.db.insert(dbm.jobOutbox).values({
    topic: 'wa-outbound',
    dedupeKey: `wa-first-touch_${conversationId}`,
    payload: { command: { listingId: sent } },
    availableAt: new Date(),
  });
  await dbm.db.insert(dbm.messages).values({
    conversationId,
    direction: 'out',
    waMessageId: `wa-first-touch:${conversationId}`,
  });
  const attempt = (listingId: string) =>
    reserve({
      operationKey: `wa-first-touch:${conversationId}:${listingId}`,
      runnerUserId: user!.id,
      conversationId,
      buyerJid,
    });
  expect(await attempt(sent)).toBeNull();
  expect(await attempt(other)).not.toBeNull();
});

it('makes the chat about the listing it was sent for, once', async () => {
  const { succeedFirstTouchCredit: succeed } = await import(
    '../src/messaging/first-touch-billing.js'
  );
  const [user] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  const [a, b] = await dbm.db
    .insert(dbm.listings)
    .values(['A', 'B'].map((name) => ({ userId: user!.id, slug: randomUUID(), addressFull: name, status: 'active' as const })))
    .returning();
  const [chat] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId: user!.id, buyerJid: `${Date.now()}1@s.whatsapp.net`, listingId: a!.id })
    .returning();
  const about = async () =>
    (
      await dbm.db
        .select({ id: dbm.conversations.listingId })
        .from(dbm.conversations)
        .where(eq(dbm.conversations.id, chat!.id))
    )[0]!.id;
  const greet = (listingId: string) =>
    succeed({
      operationKey: `wa-first-touch:${chat!.id}:${listingId}`,
      ownerToken: 'x',
      scope: { userId: user!.id, orgId: null },
      conversationId: chat!.id,
      bodyText: 'Hola',
    });
  await greet(b!.id);
  expect(await about()).toBe(b!.id);
  // The buyer moved on; settling the same message again changes nothing.
  await dbm.db.execute(
    sql`UPDATE conversations SET listing_id = ${a!.id} WHERE id = ${chat!.id}`,
  );
  await greet(b!.id);
  expect(await about()).toBe(a!.id);
  await greet(randomUUID());
  expect(await about()).toBe(a!.id);
});
