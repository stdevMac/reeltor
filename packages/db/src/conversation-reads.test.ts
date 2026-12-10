import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { conversationReads, conversations, users } from './schema';

async function seed() {
  const [u] = await db
    .insert(users)
    .values({ email: `read-state-${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  if (!u) throw new Error('user seed failed');
  const [c] = await db
    .insert(conversations)
    .values({ userId: u.id, buyerJid: `549${Date.now()}@s.whatsapp.net` })
    .returning();
  if (!c) throw new Error('conversation seed failed');
  return { userId: u.id, conversationId: c.id };
}

describe('conversation_reads', () => {
  beforeEach(async () => {
    await db.delete(conversationReads);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('is idempotent per (user, conversation) via the composite primary key', async () => {
    const { userId, conversationId } = await seed();
    const at = new Date('2026-07-24T10:00:00Z');
    const later = new Date('2026-07-24T11:00:00Z');
    await db.insert(conversationReads).values({ userId, conversationId, lastReadAt: at });
    await db
      .insert(conversationReads)
      .values({ userId, conversationId, lastReadAt: later })
      .onConflictDoUpdate({
        target: [conversationReads.userId, conversationReads.conversationId],
        set: { lastReadAt: later },
      });
    const rows = await db
      .select()
      .from(conversationReads)
      .where(eq(conversationReads.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastReadAt.toISOString()).toBe(later.toISOString());
  });

  it('cascades when the conversation is deleted', async () => {
    const { userId, conversationId } = await seed();
    await db.insert(conversationReads).values({ userId, conversationId });
    await db.delete(conversations).where(eq(conversations.id, conversationId));
    expect(await db.select().from(conversationReads)).toHaveLength(0);
  });
});
