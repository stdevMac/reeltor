import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

// vitest.config.ts injects a stub DATABASE_URL so the other (fully-mocked)
// worker tests never touch a real DB. This test exercises the actual DELETE
// query, so it must point @reeltor/db at the real test DB. We reassign the env
// var and then DYNAMICALLY import both @reeltor/db and the module under test
// inside beforeAll.
//
// @reeltor/db builds its client EAGERLY at module-eval and caches it on
// globalThis (client.ts) — so if any OTHER test file in this (singleFork)
// process imported @reeltor/db first, the cached client is bound to the STUB
// url and our dynamic import would reuse it (role "stub" does not exist). We
// clear that cache in beforeAll, after reassigning DATABASE_URL, so makeDb()
// re-runs against the real test DB regardless of test-file ordering.
process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type PurgeModule = typeof import('../src/web-chat-purge.js');

let dbm: DbModule;
let purgeStaleWebChats: PurgeModule['purgeStaleWebChats'];

const DAY = 24 * 60 * 60 * 1000;

async function newUser(): Promise<string> {
  const rows = await dbm.db
    .insert(dbm.users)
    .values({ email: `purge-${randomUUID()}@t.io` })
    .returning();
  return rows[0]!.id;
}

async function newConversation(opts: {
  userId: string;
  channel: string;
  pendingContact: boolean;
  lastMessageAt: Date;
}): Promise<string> {
  const rows = await dbm.db
    .insert(dbm.conversations)
    .values({
      userId: opts.userId,
      buyerJid: `buyer-${Math.random().toString(36).slice(2)}`,
      channel: opts.channel,
      pendingContact: opts.pendingContact,
      lastMessageAt: opts.lastMessageAt,
    })
    .returning();
  const id = rows[0]!.id;
  // One message per conversation to prove the FK cascade deletes children.
  await dbm.db
    .insert(dbm.messages)
    .values({ conversationId: id, direction: 'in', bodyText: 'hola' });
  return id;
}

beforeAll(async () => {
  // Drop any client another test file already cached against the stub URL, then
  // reset the module registry so @reeltor/db's client.ts re-evaluates and
  // rebuilds the client against the real test DB (see header note). Clearing the
  // globalThis cache alone is not enough — the `export const db` binding is fixed
  // at module-eval, so the module must actually be re-evaluated.
  const g = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await g.__reeltorPgClient__?.end?.().catch(() => {});
  g.__reeltorDb__ = undefined;
  g.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ purgeStaleWebChats } = await import('../src/web-chat-purge.js'));
});

describe('purgeStaleWebChats', () => {
  it('deletes only never-identified web chats idle beyond 14 days (cascading messages)', async () => {
    const now = new Date('2026-06-07T12:00:00Z');
    const userId = await newUser();

    // Purged: web + still pending + idle 15 days (beyond the 14-day window).
    const stale = await newConversation({
      userId,
      channel: 'web',
      pendingContact: true,
      lastMessageAt: new Date(now.getTime() - 15 * DAY),
    });
    // Kept: web + pending but only idle 2 days.
    const recent = await newConversation({
      userId,
      channel: 'web',
      pendingContact: true,
      lastMessageAt: new Date(now.getTime() - 2 * DAY),
    });
    // Kept: promoted (pending_contact=false) even though idle 30 days — a real
    // lead, never purged.
    const promoted = await newConversation({
      userId,
      channel: 'web',
      pendingContact: false,
      lastMessageAt: new Date(now.getTime() - 30 * DAY),
    });

    const deleted = await purgeStaleWebChats(now);
    // purgeStaleWebChats deletes globally; assert on our own seeded rows rather
    // than the absolute count, which is shared with other concurrent test runs.
    expect(deleted).toBeGreaterThanOrEqual(1);

    const { eq, inArray } = await import('drizzle-orm');

    const surviving = await dbm.db
      .select({ id: dbm.conversations.id })
      .from(dbm.conversations)
      .where(inArray(dbm.conversations.id, [stale, recent, promoted]));
    const survivingIds = surviving.map((r) => r.id).sort();
    // The stale row is gone; the recent and promoted rows survive.
    expect(survivingIds).toEqual([recent, promoted].sort());

    // The stale conversation's message row is gone via FK cascade.
    const orphanMessages = await dbm.db
      .select({ id: dbm.messages.id })
      .from(dbm.messages)
      .where(eq(dbm.messages.conversationId, stale));
    expect(orphanMessages).toHaveLength(0);

    // Cleanup: removing the user cascades to its remaining conversations.
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
  });
});
