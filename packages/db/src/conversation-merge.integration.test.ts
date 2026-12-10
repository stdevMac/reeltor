import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { mergeConversations } from './conversation-merge';
import {
  conversations,
  leads,
  messages,
  users,
} from './schema';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

describe('mergeConversations (DB)', () => {
  let userId: string;
  let phoneConvId: string;
  let bsuidConvId: string;

  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(users);

    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    userId = u!.id;

    const [phone] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: '15551234567@s.whatsapp.net',
        mode: 'auto',
        channel: 'whatsapp',
      })
      .returning();
    phoneConvId = phone!.id;

    const [bsuid] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: 'US.13491208655302741918@bsuid.kapso',
        buyerBsuid: 'US.13491208655302741918',
        mode: 'auto',
        channel: 'whatsapp',
      })
      .returning();
    bsuidConvId = bsuid!.id;

    await db.insert(messages).values([
      {
        conversationId: phoneConvId,
        direction: 'in',
        bodyText: 'phone thread hello',
        waMessageId: 'wa_phone_1',
      },
      {
        conversationId: bsuidConvId,
        direction: 'in',
        bodyText: 'bsuid thread hello',
        waMessageId: 'wa_bsuid_1',
      },
      {
        conversationId: bsuidConvId,
        direction: 'in',
        bodyText: 'duplicate id on phone',
        waMessageId: 'wa_phone_1',
      },
    ]);

    await db.insert(leads).values([
      {
        userId,
        buyerJid: '15551234567@s.whatsapp.net',
        conversationId: phoneConvId,
        state: 'qualified',
      },
      {
        userId,
        buyerJid: 'US.13491208655302741918@bsuid.kapso',
        buyerBsuid: 'US.13491208655302741918',
        conversationId: bsuidConvId,
        state: 'soft',
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(users);
  });

  it('merges BSUID thread into phone thread and keeps both message bodies', async () => {
    const result = await mergeConversations({
      survivorId: phoneConvId,
      mergedId: bsuidConvId,
      actorUserId: userId,
      identity: {
        buyerJid: '15551234567@s.whatsapp.net',
        buyerBsuid: 'US.13491208655302741918',
      },
    });
    expect(result).toEqual({
      status: 'merged',
      survivorId: phoneConvId,
      mergedId: bsuidConvId,
    });

    const remaining = await db.select().from(conversations);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(phoneConvId);
    expect(remaining[0]!.buyerJid).toBe('15551234567@s.whatsapp.net');
    expect(remaining[0]!.buyerBsuid).toBe('US.13491208655302741918');

    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, phoneConvId));
    // phone + unique bsuid kept; colliding wa_message_id dropped
    expect(msgs).toHaveLength(2);
    expect(msgs.map((m) => m.bodyText).sort()).toEqual([
      'bsuid thread hello',
      'phone thread hello',
    ]);

    const open = (await db.select().from(leads)).filter((l) => !l.mergedIntoLeadId);
    expect(open).toHaveLength(1);
    expect(open[0]!.buyerJid).toBe('15551234567@s.whatsapp.net');
    expect(open[0]!.buyerBsuid).toBe('US.13491208655302741918');
    expect(open[0]!.conversationId).toBe(phoneConvId);
    expect(open[0]!.state).toBe('qualified');
  });

  it('no-ops when survivor and merged are the same id', async () => {
    const result = await mergeConversations({
      survivorId: phoneConvId,
      mergedId: phoneConvId,
      actorUserId: userId,
    });
    expect(result.status).toBe('noop');
    expect(await db.select().from(conversations)).toHaveLength(2);
  });

  it('no-ops when the loser is already gone', async () => {
    await db.delete(conversations).where(eq(conversations.id, bsuidConvId));
    const result = await mergeConversations({
      survivorId: phoneConvId,
      mergedId: bsuidConvId,
      actorUserId: userId,
    });
    expect(result).toEqual({
      status: 'noop',
      survivorId: phoneConvId,
      reason: 'already_gone',
    });
  });
});
