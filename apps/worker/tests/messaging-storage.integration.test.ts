import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let storageMod: typeof import('../src/messaging/storage-drizzle');
const userIds: string[] = [];

beforeAll(async () => {
  vi.resetModules();
  dbm = await import('@reeltor/db');
  storageMod = await import('../src/messaging/storage-drizzle');
}, 30_000);

afterEach(async () => {
  for (const id of userIds.splice(0)) {
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, id));
  }
});

async function seedUser(): Promise<string> {
  const id = crypto.randomUUID();
  await dbm.db.insert(dbm.users).values({ id, email: `${id}@test.local` });
  userIds.push(id);
  return id;
}

async function seedConversation(userId: string, buyerJid: string) {
  const [row] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid, mode: 'auto', lastMessageAt: new Date() })
    .returning();
  return row!;
}

describe('conversation storage against real Postgres', () => {
  const ANA = '5491122223333@s.whatsapp.net';
  const BETO = '5491133334444@s.whatsapp.net';

  it('lists the threads in a mode and finds one by the alert it was sent', async () => {
    const userId = await seedUser();
    const storage = new storageMod.DrizzleConversationStorage(userId);
    const ana = await seedConversation(userId, ANA);
    const beto = await seedConversation(userId, BETO);
    const refs = [
      { conversationId: ana.id, buyerJid: ANA },
      { conversationId: beto.id, buyerJid: BETO },
    ];
    await storage.setMode(ANA, 'reply_pending_approval');
    await storage.setMode(BETO, 'escalated');
    expect(await storage.listByMode('reply_pending_approval')).toEqual([refs[0]]);
    expect(await storage.listByMode('escalated')).toEqual([refs[1]]);

    await dbm.db.insert(dbm.messages).values({
      conversationId: ana.id,
      direction: 'escalation_out',
      bodyText: 'aviso',
      aiMeta: { providerMessageId: 'wamid.alert' },
    });
    await dbm.db.insert(dbm.messages).values([
      {
        conversationId: ana.id,
        direction: 'escalation_out',
        bodyText: 'borrador',
        aiMeta: { providerMessageId: 'wamid.draft', proposal: true },
      },
      {
        conversationId: ana.id,
        direction: 'escalation_out',
        bodyText: 'agregó',
        aiMeta: { providerMessageId: 'wamid.added', proposalId: 'wamid.draft' },
      },
    ]);
    for (const id of ['wamid.draft', 'wamid.added']) {
      expect(await storage.resolveByMessageId(id)).toEqual({
        ...refs[0],
        proposalId: 'wamid.draft',
      });
    }
    expect(await storage.resolveByMessageId('wamid.alert')).toEqual({
      ...refs[0],
      proposalId: null,
    });
    expect(await storage.resolveByMessageId('wamid.other')).toBeNull();
  });

  it('hands a parked draft to only one of two approvals', async () => {
    const userId = await seedUser();
    const storage = new storageMod.DrizzleConversationStorage(userId);
    await seedConversation(userId, ANA);
    await storage.setPendingDraft(ANA, 'borrador');
    expect(await storage.claimPendingDraft(ANA, 'otro')).toBe(false);
    const claims = await Promise.all([
      storage.claimPendingDraft(ANA, 'borrador'),
      storage.claimPendingDraft(ANA, 'borrador'),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await storage.getPendingDraft(ANA)).toBeNull();
  });

  it('keeps an opt-out unless the agent takes the thread over', async () => {
    const userId = await seedUser();
    const storage = new storageMod.DrizzleConversationStorage(userId);
    await seedConversation(userId, ANA);
    await storage.setMode(ANA, 'opted_out');
    await storage.setMode(ANA, 'escalated');
    expect(await storage.getMode(ANA)).toBe('opted_out');
    await storage.setMode(ANA, 'taken_over');
    expect(await storage.getMode(ANA)).toBe('taken_over');
  });

  it('gives each new escalation its own reminders', async () => {
    const userId = await seedUser();
    const storage = new storageMod.DrizzleConversationStorage(userId);
    const ana = await seedConversation(userId, ANA);
    await dbm.db
      .update(dbm.conversations)
      .set({ escalationPingCount: 2, escalationLastPingAt: new Date() })
      .where(eq(dbm.conversations.id, ana.id));
    await storage.setLastEscalatedAt(ANA, new Date());
    const [row] = await dbm.db
      .select()
      .from(dbm.conversations)
      .where(eq(dbm.conversations.id, ana.id));
    expect(row?.escalationPingCount).toBe(0);
    expect(row?.escalationLastPingAt).toBeNull();
  });
});
