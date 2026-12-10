import { beforeEach, describe, expect, it } from 'vitest';
import { conversations, db, messages, users } from '@reeltor/db';
import {
  countPausedConversations,
  getConversationModeCounts,
  listConversationsForAgent,
  type ConversationMode,
} from './threads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

/** Seed a conversation directly with the on-listing-chat columns so we can
 * exercise the pending_contact gate without going through the WA recorder. */
async function seedConversation(opts: {
  userId: string;
  buyerJid: string;
  buyerName?: string | null;
  channel?: string;
  pendingContact?: boolean;
  mode?: ConversationMode;
}): Promise<string> {
  const [conv] = await db
    .insert(conversations)
    .values({
      userId: opts.userId,
      buyerJid: opts.buyerJid,
      buyerName: opts.buyerName ?? null,
      channel: opts.channel ?? 'whatsapp',
      pendingContact: opts.pendingContact ?? false,
      mode: opts.mode ?? 'auto',
      lastMessageAt: new Date(),
    })
    .returning();
  if (!conv) throw new Error('conv seed failed');
  return conv.id;
}

describe('threads — pending web sessions are hidden from inbox + counts', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('listConversationsForAgent omits a pending web session, includes a normal one', async () => {
    const userId = await seedAgent();
    await seedConversation({
      userId,
      buyerJid: 'web:anon_pending@web',
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
    });
    const normalId = await seedConversation({
      userId,
      buyerJid: '5491100000001@s.whatsapp.net',
      buyerName: 'Visible Buyer',
      mode: 'auto',
    });

    const rows = await listConversationsForAgent(userId);
    expect(rows.map((r) => r.id)).toEqual([normalId]);
  });

  it('listConversationsForAgent includes a promoted (pendingContact=false) web session', async () => {
    const userId = await seedAgent();
    const promotedId = await seedConversation({
      userId,
      buyerJid: 'web:promoted@web',
      buyerName: 'Promoted Buyer',
      channel: 'web',
      pendingContact: false,
      mode: 'auto',
    });

    const rows = await listConversationsForAgent(userId);
    expect(rows.map((r) => r.id)).toEqual([promotedId]);
  });

  it('getConversationModeCounts does not count a pending web session', async () => {
    const userId = await seedAgent();
    await seedConversation({
      userId,
      buyerJid: 'web:anon_pending@web',
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
    });
    await seedConversation({
      userId,
      buyerJid: '5491100000002@s.whatsapp.net',
      mode: 'auto',
    });

    const counts = await getConversationModeCounts(userId);
    expect(counts.all).toBe(1);
    expect(counts.auto).toBe(1);
  });

  it('countPausedConversations ignores a pending + paused conversation', async () => {
    const userId = await seedAgent();
    // A pending web session that is also paused must not inflate the paused
    // counter the agent sees on the inbox toggle.
    await seedConversation({
      userId,
      buyerJid: 'web:anon_paused@web',
      channel: 'web',
      pendingContact: true,
      mode: 'paused',
    });
    await seedConversation({
      userId,
      buyerJid: '5491100000003@s.whatsapp.net',
      mode: 'paused',
    });
    await seedConversation({
      userId,
      buyerJid: '5491100000004@s.whatsapp.net',
      mode: 'auto',
    });

    const { paused, auto } = await countPausedConversations(userId);
    // countPausedConversations returns the raw pg count (a string); coerce so
    // the assertion is robust to the driver's numeric representation.
    expect(Number(paused)).toBe(1);
    expect(Number(auto)).toBe(1);
  });
});

describe('threads — reply_pending_approval is a needs-agent state', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('needs_agent filter returns escalated, awaiting_agent AND reply_pending_approval', async () => {
    const userId = await seedAgent();
    const pendingApprovalId = await seedConversation({
      userId,
      buyerJid: '5491100000010@s.whatsapp.net',
      mode: 'reply_pending_approval',
    });
    const escalatedId = await seedConversation({
      userId,
      buyerJid: '5491100000011@s.whatsapp.net',
      mode: 'escalated',
    });
    await seedConversation({
      userId,
      buyerJid: '5491100000012@s.whatsapp.net',
      mode: 'auto',
    });

    const rows = await listConversationsForAgent(userId, { mode: 'needs_agent' });
    expect(rows.map((r) => r.id).sort()).toEqual(
      [escalatedId, pendingApprovalId].sort(),
    );
  });

  it('getConversationModeCounts counts reply_pending_approval into needs_agent', async () => {
    const userId = await seedAgent();
    await seedConversation({
      userId,
      buyerJid: '5491100000013@s.whatsapp.net',
      mode: 'reply_pending_approval',
    });
    const counts = await getConversationModeCounts(userId);
    expect(counts.needs_agent).toBe(1);
    expect(counts.all).toBe(1);
  });
});
