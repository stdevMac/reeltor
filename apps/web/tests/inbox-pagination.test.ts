import { beforeEach, describe, expect, it } from 'vitest';
import { agentProfile, conversations, db, messages, users } from '@reeltor/db';
import {
  clampInboxOffset,
  clampInboxPageSize,
  clampTranscriptLimit,
  getConversationWithMessages,
  INBOX_MAX_PAGE_SIZE,
  listConversationsPageForAgent,
  TRANSCRIPT_PAGE_SIZE,
} from '../src/lib/threads';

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

describe('inbox list pagination', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('clamps page size and offset to sane bounds', () => {
    expect(clampInboxPageSize(undefined)).toBe(30);
    expect(clampInboxPageSize(0)).toBe(1);
    expect(clampInboxPageSize(-5)).toBe(1);
    expect(clampInboxPageSize(10_000)).toBe(INBOX_MAX_PAGE_SIZE);
    expect(clampInboxPageSize(Number.NaN)).toBe(30);
    expect(clampInboxOffset(undefined)).toBe(0);
    expect(clampInboxOffset(-1)).toBe(0);
    expect(clampInboxOffset(9_999_999)).toBe(5_000);
  });

  it('returns one bounded page at a time with a hasMore signal and no overlap', async () => {
    const userId = await seedAgent();
    for (let i = 0; i < 5; i++) {
      await db.insert(conversations).values({
        userId,
        buyerJid: `54911000000${i}@s.whatsapp.net`,
        buyerName: `Buyer ${i}`,
        lastMessageAt: new Date(Date.UTC(2026, 7, 1, 9, i)),
      });
    }

    const p1 = await listConversationsPageForAgent(userId, { limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.items.map((r) => r.buyerName)).toEqual(['Buyer 4', 'Buyer 3']);

    const p2 = await listConversationsPageForAgent(userId, {
      limit: 2,
      offset: 2,
    });
    const p3 = await listConversationsPageForAgent(userId, {
      limit: 2,
      offset: 4,
    });
    expect(p3.hasMore).toBe(false);

    const seen = [...p1.items, ...p2.items, ...p3.items].map((r) => r.id);
    expect(new Set(seen).size).toBe(5);
  });

  it('keeps a stable order when several threads share the same lastMessageAt', async () => {
    const userId = await seedAgent();
    const at = new Date('2026-08-01T09:00:00Z');
    for (let i = 0; i < 4; i++) {
      await db.insert(conversations).values({
        userId,
        buyerJid: `54911111111${i}@s.whatsapp.net`,
        buyerName: `Tie ${i}`,
        lastMessageAt: at,
      });
    }
    const a = await listConversationsPageForAgent(userId, { limit: 2 });
    const b = await listConversationsPageForAgent(userId, { limit: 2, offset: 2 });
    expect(new Set([...a.items, ...b.items].map((r) => r.id)).size).toBe(4);
  });
});

describe('transcript bounding', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('clamps the transcript window', () => {
    expect(clampTranscriptLimit(undefined)).toBe(TRANSCRIPT_PAGE_SIZE);
    expect(clampTranscriptLimit(0)).toBe(1);
    expect(clampTranscriptLimit(10_000)).toBe(500);
    expect(clampTranscriptLimit(Number.NaN)).toBe(TRANSCRIPT_PAGE_SIZE);
  });

  it('returns the newest window oldest-first and flags earlier messages', async () => {
    const userId = await seedAgent();
    const [c] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: `5491199999999@s.whatsapp.net`,
        lastMessageAt: new Date('2026-08-01T10:00:00Z'),
      })
      .returning();
    if (!c) throw new Error('conversation seed failed');
    for (let i = 0; i < 6; i++) {
      await db.insert(messages).values({
        conversationId: c.id,
        direction: i % 2 === 0 ? 'in' : 'out',
        bodyText: `m${i}`,
        createdAt: new Date(Date.UTC(2026, 7, 1, 9, i)),
      });
    }

    const windowed = await getConversationWithMessages(userId, c.id, 3);
    expect(windowed?.messages.map((m) => m.bodyText)).toEqual(['m3', 'm4', 'm5']);
    expect(windowed?.hasEarlierMessages).toBe(true);

    const whole = await getConversationWithMessages(userId, c.id, 50);
    expect(whole?.messages).toHaveLength(6);
    expect(whole?.hasEarlierMessages).toBe(false);
  });
});
