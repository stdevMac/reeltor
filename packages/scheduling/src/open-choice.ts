import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { db, messages } from '@reeltor/db';
import { messageDelivered, messageKind } from '@reeltor/db/message-kind';

/** What the numbers in a message to a buyer stand for: `aiMeta.choices`. */
export type NumberedChoices =
  | {
      of: 'times';
      listingId: string | null;
      slots: { startAt: string; endAt: string }[];
    }
  /** `toVisit`: the buyer asked for a visit, and we ask to which. */
  | { of: 'listings'; ids: string[]; toVisit?: true };

export interface OpenChoice {
  messageId: string;
  choices: NumberedChoices;
  /** The assistant has asked something else since, so a number may answer that. */
  askedSince: boolean;
}

/** Times go stale. Listings do not: an answer the next morning still counts. */
const TIMES_OPEN_FOR_MS = 60 * 60 * 1000;
/** More of our messages than this after a question, and it is forgotten. */
const LOOK_BACK = 10;
/** Not the one inside a link. */
const ASKS = /\?(?=[\s)"'”»*_]|$)/;
/** A list of its own, which a number then answers. */
const NUMBERED = /^\W*1\s*[.)][\s\S]*^\W*2\s*[.)]/m;

/**
 * What the buyer got from the assistant, newest first, back to the last message
 * from a person or the last automatic notice.
 */
async function assistantMessages(conversationId: string) {
  const rows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      waMessageId: messages.waMessageId,
      bodyText: messages.bodyText,
      aiMeta: messages.aiMeta,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        inArray(messages.direction, ['out', 'agent_reply_in']),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(LOOK_BACK);
  const got = rows
    .filter((row) => messageDelivered(row))
    .map((row) => ({ ...row, kind: messageKind(row) }));
  const end = got.findIndex((row) => row.kind !== 'ai' && row.kind !== 'holding');
  return end < 0 ? got : got.slice(0, end);
}

export interface Suggestion {
  ids: string[];
  /** It was the assistant's newest reply, so "that one" is one of these. */
  justNow: boolean;
  /** What the buyer wrote since. */
  since: string[];
}

/**
 * The listings the assistant proposed last. Forgotten once the buyer opened a
 * listing's link, or was given a list to pick from.
 */
export async function lastSuggestion(
  conversationId: string,
): Promise<Suggestion | null> {
  const replies = (await assistantMessages(conversationId)).filter((r) => r.kind === 'ai');
  const meta = (row: (typeof replies)[number]) =>
    (row.aiMeta ?? {}) as { suggestedListingIds?: string[]; choices?: unknown };
  const at = replies.findIndex(
    (r) => meta(r).suggestedListingIds?.length || meta(r).choices !== undefined,
  );
  const row = replies[at];
  const ids = row && meta(row).suggestedListingIds;
  if (!row || !ids?.length) return null;
  const written = await db
    .select({ text: messages.bodyText })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, 'in'),
        gt(messages.createdAt, row.createdAt),
      ),
    );
  const since = written.map((m) => m.text ?? '');
  if (since.some((text) => text.includes('[#'))) return null;
  return { ids, justNow: at === 0, since };
}

/** When the buyer last wrote. */
async function lastWritten(conversationId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(eq(messages.conversationId, conversationId), eq(messages.direction, 'in')),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return row?.at ?? null;
}

/**
 * What a number from the buyer stands for. A number answers the last thing they
 * were sent, so the choices end with anything a person wrote to them and with
 * any automatic notice. Only the assistant's own replies ("yes, there is a
 * garage") and "I am asking the agent" leave them open.
 *
 * The number is in the transcript already, and may have waited there while the
 * agent approved a list: it does not answer what was sent after it. Say `arriving`
 * when it is not stored yet.
 */
export async function openChoice(
  conversationId: string | null,
  { arriving = false } = {},
): Promise<OpenChoice | null> {
  if (!conversationId) return null;
  const written = arriving ? null : await lastWritten(conversationId);
  let askedSince = false;
  for (const row of await assistantMessages(conversationId)) {
    if (written && row.createdAt > written) continue;
    const meta = (row.aiMeta ?? {}) as {
      choices?: NumberedChoices | null;
      suggestedListingIds?: string[];
    };
    if (meta.choices !== undefined) {
      const { choices } = meta;
      const stale =
        choices?.of === 'times' && Date.now() - row.createdAt.getTime() > TIMES_OPEN_FOR_MS;
      return choices && !stale ? { messageId: row.id, choices, askedSince } : null;
    }
    if (NUMBERED.test(row.bodyText ?? '')) return null;
    askedSince ||= ASKS.test(row.bodyText ?? '') || Boolean(meta.suggestedListingIds?.length);
  }
  return null;
}

/** The visit times the buyer can pick from, while they are about this listing. */
export async function openViewingOffer(
  conversationId: string | null,
  listingId: string | null,
) {
  const open = await openChoice(conversationId);
  return open?.choices.of === 'times' && open.choices.listingId === listingId
    ? { ...open, slots: open.choices.slots }
    : null;
}

/** The buyer has picked: the same number again picks nothing. */
export async function closeChoice(messageId: string): Promise<void> {
  await db
    .update(messages)
    .set({ aiMeta: sql`${messages.aiMeta} || '{"choices": null}'::jsonb` })
    .where(eq(messages.id, messageId));
}
