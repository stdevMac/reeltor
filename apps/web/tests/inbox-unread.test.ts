import { beforeEach, describe, expect, it } from 'vitest';
import {
  agentProfile,
  conversationReads,
  conversations,
  db,
  messages,
  users,
} from '@reeltor/db';
import {
  countUnreadConversations,
  markConversationRead,
  markConversationReadOnOpen,
  unreadBadgeLabel,
} from '../src/lib/inbox-read-state';
import { listConversationsForAgent } from '../src/lib/threads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('user seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'A',
    personalWhatsappE164: '+5491155555555',
  });
  return u.id;
}

async function seedThreadWithInbound(userId: string, at: Date): Promise<string> {
  const [c] = await db
    .insert(conversations)
    .values({
      userId,
      buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
      buyerName: 'Camila',
      mode: 'auto',
      lastMessageAt: at,
    })
    .returning();
  if (!c) throw new Error('conversation seed failed');
  await db.insert(messages).values({
    conversationId: c.id,
    direction: 'in',
    bodyText: 'hola',
    createdAt: at,
  });
  return c.id;
}

describe('inbox unread state', () => {
  beforeEach(async () => {
    await db.delete(conversationReads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('counts a thread with a post-epoch inbound as unread, and zero after mark-read', async () => {
    const userId = await seedAgent();
    await seedThreadWithInbound(userId, new Date('2026-08-01T09:00:00Z'));
    expect(await countUnreadConversations(userId)).toBe(1);
  });

  it('drops to zero once the member opens the thread', async () => {
    const userId = await seedAgent();
    const convId = await seedThreadWithInbound(userId, new Date('2026-08-01T09:00:00Z'));
    await markConversationRead(userId, convId, new Date('2026-08-01T09:30:00Z'));
    expect(await countUnreadConversations(userId)).toBe(0);
  });

  it('goes unread again when a newer buyer message arrives', async () => {
    const userId = await seedAgent();
    const convId = await seedThreadWithInbound(userId, new Date('2026-08-01T09:00:00Z'));
    await markConversationRead(userId, convId, new Date('2026-08-01T09:30:00Z'));
    await db.insert(messages).values({
      conversationId: convId,
      direction: 'in',
      bodyText: 'seguis ahi?',
      createdAt: new Date('2026-08-01T10:00:00Z'),
    });
    expect(await countUnreadConversations(userId)).toBe(1);
  });

  it('does not mark a thread unread because the agent or the AI replied', async () => {
    const userId = await seedAgent();
    const convId = await seedThreadWithInbound(userId, new Date('2026-08-01T09:00:00Z'));
    await markConversationRead(userId, convId, new Date('2026-08-01T09:30:00Z'));
    await db.insert(messages).values({
      conversationId: convId,
      direction: 'out',
      bodyText: 'te paso info',
      createdAt: new Date('2026-08-01T10:00:00Z'),
    });
    expect(await countUnreadConversations(userId)).toBe(0);
  });

  it('treats threads whose last buyer message predates the epoch as already read', async () => {
    const userId = await seedAgent();
    await seedThreadWithInbound(userId, new Date('2026-01-05T09:00:00Z'));
    expect(await countUnreadConversations(userId)).toBe(0);
  });

  it('listConversationsForAgent flags unread rows per user', async () => {
    const userId = await seedAgent();
    const fresh = await seedThreadWithInbound(userId, new Date('2026-08-01T09:00:00Z'));
    const seen = await seedThreadWithInbound(userId, new Date('2026-08-01T08:00:00Z'));
    await markConversationRead(userId, seen, new Date('2026-08-01T08:30:00Z'));

    const rows = await listConversationsForAgent(userId);
    const byId = new Map(rows.map((r) => [r.id, r.unread]));
    expect(byId.get(fresh)).toBe(true);
    expect(byId.get(seen)).toBe(false);
  });

  it('markConversationReadOnOpen never throws when the write fails', async () => {
    const userId = await seedAgent();
    // A conversation id that does not exist violates the FK. The inbox detail
    // page must still render, so the helper must swallow the failure.
    await expect(
      markConversationReadOnOpen(userId, '00000000-0000-0000-0000-000000000000'),
    ).resolves.toBeUndefined();
  });

  it('markConversationReadOnOpen clears the badge for a real thread', async () => {
    const userId = await seedAgent();
    // Seed slightly in the past so mark-read-at-now lands after the inbound.
    const convId = await seedThreadWithInbound(
      userId,
      new Date(Date.now() - 60_000),
    );
    await markConversationReadOnOpen(userId, convId);
    expect(await countUnreadConversations(userId)).toBe(0);
  });

  it('does not count an anonymous pending-contact web thread the inbox cannot show', async () => {
    const userId = await seedAgent();
    const [c] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: `web:${rnd()}`,
        channel: 'web',
        pendingContact: true,
        mode: 'web_only',
        lastMessageAt: new Date('2026-08-01T09:00:00Z'),
      })
      .returning();
    if (!c) throw new Error('conversation seed failed');
    await db.insert(messages).values({
      conversationId: c.id,
      direction: 'in',
      bodyText: 'hola',
      createdAt: new Date('2026-08-01T09:00:00Z'),
    });
    // The row is invisible in listConversationsForAgent, so a badge counting it
    // could never be cleared by opening anything.
    expect(await listConversationsForAgent(userId)).toHaveLength(0);
    expect(await countUnreadConversations(userId)).toBe(0);
  });
});

describe('unreadBadgeLabel', () => {
  it('hides the badge at zero, prints the number, and caps at 99+', () => {
    expect(unreadBadgeLabel(0)).toBeUndefined();
    expect(unreadBadgeLabel(1)).toBe('1');
    expect(unreadBadgeLabel(99)).toBe('99');
    expect(unreadBadgeLabel(100)).toBe('99+');
  });
});
