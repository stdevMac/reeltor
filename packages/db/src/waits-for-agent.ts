import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { db } from './client';
import { messages } from './schema';
import { messageDeliveredSql, messageKindIn, messageKindSql, visibleMessageSql, wroteInAppSql } from './message-kind';

// Plain table names: drizzle drops the prefix in correlated subqueries, so the
// query must read `conversations` under its own name.

/**
 * A question the web chat passed on to the agent (`ai_meta.passedOn`) that
 * nobody has answered by hand. The thread may stay automatic: the next question
 * may be one the assistant can take.
 */
export function passedOnUnansweredSql(): SQL<boolean> {
  return sql<boolean>`(conversations.mode IN ('auto', 'paused', 'taken_over') AND EXISTS (
    SELECT 1 FROM messages asked
    WHERE asked.conversation_id = conversations.id
      AND asked.ai_meta->'passedOn' = 'true'::jsonb
      AND asked.ai_meta->'handled' IS DISTINCT FROM 'true'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM messages reply
        WHERE reply.conversation_id = conversations.id
          AND reply.created_at > asked.created_at
          AND ${messageKindIn(['agent_inbox', 'agent_phone'], 'reply')}
          AND ${messageDeliveredSql('reply')}
      )
  ))`;
}

/** "Gracias!", "ok", "👍": closes a chat and needs no answer. "??" does. */
const CLOSING_WORDS =
  '^[^?\\w]*((ok|okay|okey|dale|perfecto?|perfect|great|genial|listo|b[aá]rbaro|buen[ií]simo|excelente|got it|sounds good|combinado|beleza|[oó]timo|muchas|mil|muito|many|thanks|thank you|thx|gracias|obrigad[oa]|valeu|so much|very much|see you|nos vemos|hasta luego|at[eé] logo|un saludo|saludos|igualmente|chau|bye)[^?\\w]*)*$';

/**
 * The buyer wrote something that only the agent can answer, and nobody has. Not
 * for ever: a chat that went quiet a week ago is over, or was settled some other
 * way. A "thanks" after the question takes nothing back.
 */
function buyerUnansweredSql(): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM messages said
    WHERE said.conversation_id = conversations.id
      AND ${messageKindSql('said')} = 'buyer'
      AND ${visibleMessageSql('said')}
      AND (conversations.mode <> 'auto' OR NOT ${wroteInAppSql('said')})
      AND COALESCE(said.ai_meta->>'source', '') <> 'viewing_request'
      AND said.ai_meta->'handled' IS DISTINCT FROM 'true'::jsonb
      AND said.created_at > now() - interval '7 days'
      AND (said.media IS NOT NULL OR COALESCE(said.body_text, '') !~* ${CLOSING_WORDS})
      AND NOT EXISTS (
        SELECT 1 FROM messages reply
        WHERE reply.conversation_id = conversations.id
          AND reply.created_at > said.created_at
          AND ${visibleMessageSql('reply')}
          -- The rest is sent on its own and answers nothing.
          AND ${messageKindIn(['agent_inbox', 'agent_phone', 'ai'], 'reply')}
          -- Nor does one that never reached them.
          AND ${messageDeliveredSql('reply')}
      )
  )`;
}

/** The buyer of this thread is waiting for a person. */
export function waitsForAgentSql(): SQL<boolean> {
  return sql<boolean>`(conversations.mode IN ('awaiting_agent', 'escalated')
    OR ${passedOnUnansweredSql()}
    OR (conversations.mode IN ('auto', 'taken_over', 'paused') AND ${buyerUnansweredSql()}))`;
}

/** The same, or a draft waits for their OK. */
export function needsAgentSql(): SQL<boolean> {
  return sql<boolean>`(conversations.mode = 'reply_pending_approval' OR ${waitsForAgentSql()})`;
}

/**
 * The agent took this thread in hand or gave it back: whatever was open is
 * settled, also when they answered by phone.
 */
export async function settleOpenQuestions(
  tx: Pick<typeof db, 'update'>,
  conversationId: string,
): Promise<void> {
  await tx
    .update(messages)
    .set({ aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || '{"handled": true}'::jsonb` })
    .where(
      and(
        eq(messages.conversationId, conversationId),
        sql`(${messages.aiMeta}->'passedOn' = 'true'::jsonb OR (
          ${messages.direction} = 'in' AND ${messages.createdAt} > now() - interval '8 days'))`,
      ),
    );
}
