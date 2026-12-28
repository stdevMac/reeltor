import { sql, type SQL } from 'drizzle-orm';

/**
 * What a stored `messages` row is. Writers describe a row with `direction` plus
 * free-form `ai_meta`, so every reader that needs more than "the buyer wrote
 * this" (direction 'in') asks here. Covers the rows v1.4.0 stored as well.
 */
export type MessageKind =
  | 'buyer'
  /** Typed by the agent in the inbox. */
  | 'agent_inbox'
  /** Relayed from the agent's own phone. */
  | 'agent_phone'
  /** The agent's opening message about a listing, sent from the matching panel. */
  | 'first_touch'
  | 'ai'
  /** "I'm passing this on to the agent": answers nothing. */
  | 'holding'
  /** Automatic confirmation, reminder or cancellation of a viewing. */
  | 'viewing_notice'
  /** Sent to the agent about this buyer: an alert, an addition or a draft. */
  | 'agent_alert'
  /** A line for the agent in the transcript. */
  | 'note'
  /** Delivery bookkeeping without text. Nobody should see it. */
  | 'hidden';

export interface MessageRow {
  direction: string;
  /** Leave out only when the kind of a v1.4 first touch does not matter. */
  waMessageId?: string | null;
  bodyText?: string | null;
  aiMeta?: unknown;
}

const AI_SOURCES = ['ai_assist', 'web_chat', 'viewing_policy_error'] as const;
/** v1.4 marked first touches with nothing but their key. */
const FIRST_TOUCH_KEY = 'wa-first-touch:';

function metaOf(row: MessageRow): Record<string, unknown> {
  return (row.aiMeta ?? {}) as Record<string, unknown>;
}

export function messageKind(row: MessageRow): MessageKind {
  const meta = metaOf(row);
  switch (row.direction) {
    case 'in':
      return 'buyer';
    case 'escalation_out':
      return 'agent_alert';
    case 'agent_reply_in':
      return 'agent_phone';
    case 'out':
      if (meta.source === 'viewing_notification' || meta.viewingNotice === true) {
        return 'viewing_notice';
      }
      if (
        meta.firstTouch === true ||
        row.waMessageId?.startsWith(FIRST_TOUCH_KEY)
      ) {
        return 'first_touch';
      }
      if (meta.holding === true) return 'holding';
      return (AI_SOURCES as readonly unknown[]).includes(meta.source)
        ? 'ai'
        : 'agent_inbox';
    default:
      return row.bodyText ? 'note' : 'hidden';
  }
}

/** False when we know the message never arrived. */
export function messageDelivered(row: MessageRow): boolean {
  const meta = metaOf(row);
  return meta.deliveryState !== 'failed' && meta.delivery !== 'failed';
}

/**
 * Whose words the buyer has read, for a prompt: null when they never saw them.
 * Only 'ai' implies that the AI introduced itself, so what went out without
 * that (first touches, viewing notices) counts as the agent's side.
 */
export function messageSpeaker(row: MessageRow): 'buyer' | 'ai' | 'agent' | null {
  const kind = messageKind(row);
  if (kind === 'buyer') return 'buyer';
  if (kind === 'agent_alert' || kind === 'note' || kind === 'hidden') return null;
  if (!messageDelivered(row)) return null;
  return kind === 'ai' || kind === 'holding' ? 'ai' : 'agent';
}

// The same rules in SQL. `table` is the name or alias of `messages` in the
// query; plain names, because drizzle drops the prefix in correlated subqueries.

export function messageKindSql(table = 'messages'): SQL<MessageKind> {
  const t = sql.raw(table);
  const sources = sql.join(
    AI_SOURCES.map((source) => sql.raw(`'${source}'`)),
    sql`, `,
  );
  return sql<MessageKind>`(CASE ${t}.direction::text
    WHEN 'in' THEN 'buyer'
    WHEN 'escalation_out' THEN 'agent_alert'
    WHEN 'agent_reply_in' THEN 'agent_phone'
    WHEN 'out' THEN CASE
      WHEN ${t}.ai_meta->>'source' = 'viewing_notification'
        OR ${t}.ai_meta->'viewingNotice' = 'true'::jsonb THEN 'viewing_notice'
      WHEN ${t}.ai_meta->'firstTouch' = 'true'::jsonb
        OR starts_with(${t}.wa_message_id, ${sql.raw(`'${FIRST_TOUCH_KEY}'`)}) THEN 'first_touch'
      WHEN ${t}.ai_meta->'holding' = 'true'::jsonb THEN 'holding'
      WHEN ${t}.ai_meta->>'source' IN (${sources}) THEN 'ai'
      ELSE 'agent_inbox' END
    ELSE CASE WHEN COALESCE(${t}.body_text, '') = '' THEN 'hidden' ELSE 'note' END
  END)`;
}

/** `messageSpeaker` for queries that must not load the raw metadata. */
export function messageSpeakerSql(
  table = 'messages',
): SQL<'buyer' | 'ai' | 'agent' | null> {
  return sql`(CASE
    WHEN ${messageKindIn(['buyer'], table)} THEN 'buyer'
    WHEN NOT ${messageDeliveredSql(table)} THEN NULL
    WHEN ${messageKindIn(['ai', 'holding'], table)} THEN 'ai'
    WHEN ${messageKindIn(['agent_alert', 'note', 'hidden'], table)} THEN NULL
    ELSE 'agent' END)`;
}

export function messageKindIn(kinds: MessageKind[], table = 'messages'): SQL<boolean> {
  return sql<boolean>`${messageKindSql(table)} IN (${sql.join(
    kinds.map((kind) => sql.raw(`'${kind}'`)),
    sql`, `,
  )})`;
}

export function messageDeliveredSql(table = 'messages'): SQL<boolean> {
  const t = sql.raw(table);
  return sql<boolean>`(${t}.ai_meta->>'deliveryState' IS DISTINCT FROM 'failed'
    AND ${t}.ai_meta->>'delivery' IS DISTINCT FROM 'failed')`;
}

/** Everything but delivery bookkeeping. */
export function visibleMessageSql(table = 'messages'): SQL<boolean> {
  return sql<boolean>`NOT ${messageKindIn(['hidden'], table)}`;
}

/** The AI has written to this buyer, and so introduced itself. */
export function aiReplySql(table = 'messages'): SQL<boolean> {
  return sql<boolean>`(${messageKindIn(['ai', 'holding'], table)}
    AND ${messageDeliveredSql(table)})`;
}

/**
 * A buyer message that came through a messaging app. The website's contact and
 * viewing forms also write into WhatsApp threads.
 */
export function wroteInAppSql(table = 'messages'): SQL<boolean> {
  const t = sql.raw(table);
  return sql<boolean>`(${t}.direction = 'in'
    AND COALESCE(${t}.ai_meta->>'source', '')
      NOT IN ('public_site_contact', 'viewing_request', 'web_chat'))`;
}
