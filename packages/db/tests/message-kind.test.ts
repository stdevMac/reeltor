import { afterAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import {
  aiReplySql,
  messageDelivered,
  messageDeliveredSql,
  messageKind,
  messageKindSql,
  messageSpeaker,
  messageSpeakerSql,
  visibleMessageSql,
} from '../src/message-kind';
import { conversations, messages, users } from '../src/schema';

const userId = crypto.randomUUID();
afterAll(() => db.delete(users).where(eq(users.id, userId)));

/** Every direction with every marker, well formed or not. */
const DIRECTIONS = ['in', 'out', 'escalation_out', 'agent_reply_in', 'system'] as const;
const SOURCES = [
  'ai_assist',
  'web_chat',
  'viewing_policy_error',
  'viewing_notification',
  'manual_agent',
  'something_new',
];
const MARKS: Array<Record<string, unknown>> = [
  {},
  { holding: true },
  { holding: 'true' },
  { firstTouch: true },
  { firstTouch: true, holding: true },
  { viewingNotice: true },
  { viewingNotice: false, delivery: 'failed' },
  { deliveryState: 'failed' },
  { deliveryState: 'accepted', delivery: 'failed' },
  { deliveryState: null },
];
const METAS = [
  null,
  ...MARKS,
  ...SOURCES.flatMap((source) => MARKS.map((mark) => ({ source, ...mark }))),
];
const KEYS = [null, 'wamid.1', 'wa-first-touch:', 'wa-first-touch:c1:l1'];

it('gives the same answer in TypeScript and in SQL', async () => {
  await db.insert(users).values({ id: userId, email: `${userId}@test.local` });
  const rows = DIRECTIONS.flatMap((direction) =>
    METAS.flatMap((aiMeta) =>
      KEYS.flatMap((key) =>
        [null, '', 'hola'].map((bodyText) => ({ direction, aiMeta, key, bodyText })),
      ),
    ),
  );
  // One thread per row: the message key is unique within a thread.
  const threads = rows.map((_, i) => ({
    id: crypto.randomUUID(),
    userId,
    buyerJid: `${i}@s.whatsapp.net`,
  }));
  for (let i = 0; i < rows.length; i += 1000) {
    await db.insert(conversations).values(threads.slice(i, i + 1000));
    await db.insert(messages).values(
      rows.slice(i, i + 1000).map(({ key, ...row }, j) => ({
        ...row,
        waMessageId: key,
        conversationId: threads[i + j]!.id,
      })),
    );
  }
  const stored = await db
    .select({
      row: messages,
      kind: messageKindSql(),
      speaker: messageSpeakerSql(),
      delivered: messageDeliveredSql(),
      visible: visibleMessageSql(),
      aiReply: aiReplySql(),
    })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(eq(conversations.userId, userId));
  expect(stored).toHaveLength(rows.length);
  for (const { row, ...inSql } of stored) {
    const kind = messageKind(row);
    const delivered = messageDelivered(row);
    expect(inSql, JSON.stringify(row)).toEqual({
      kind,
      speaker: messageSpeaker(row),
      delivered,
      visible: kind !== 'hidden',
      aiReply: delivered && (kind === 'ai' || kind === 'holding'),
    });
  }
});
