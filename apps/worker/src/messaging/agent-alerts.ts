import { and, eq, sql } from 'drizzle-orm';
import { conversations, db, messages } from '@reeltor/db';
import { defaultLocale, type Locale } from '@reeltor/i18n';
import {
  emailWithAdditions,
  formatLaterAdditions,
  type AlertEmail,
} from './formatter';
import { loadOpenThread } from './message-recorder';
import { isOpenQuestion, type OpenMessage, type OpenThread } from './unanswered';

/** A message for the agent that is sent outside the buyer's turn. */
export interface AgentAlert {
  userId: string;
  summary: string;
  /** What an email says instead; without it, only that the buyer waits. */
  email?: AlertEmail;
  /** The buyer thread it is about, when there is one. */
  conversationId?: string;
  /** Set when it was held for business hours: marks its transcript row. */
  alertId?: string;
  /** The language of `summary`. */
  agentLocale?: Locale;
  /** A briefing: worth a WhatsApp message, never an "answer this buyer" email. */
  digest?: true;
}

/**
 * What a held alert should say by now, with everything the buyer added since.
 * Null when nobody waits for that answer any more.
 */
export function composeHeldAlert(
  alert: AgentAlert,
  mode: string,
  thread: OpenThread,
): Pick<AgentAlert, 'summary' | 'email'> & { additions: OpenMessage[] } | null {
  // In a chat the agent took over unseen, the question still waits for them.
  if (mode === 'auto' || mode === 'opted_out') return null;
  if (!alert.alertId || thread.heldAlert?.alertId !== alert.alertId) return null;
  const additions = thread.open.filter(
    (m) => isOpenQuestion(m) && !m.held && !m.forwarded,
  );
  const { summary, email } = alert;
  if (additions.length === 0) return { summary, email, additions };
  const locale = alert.agentLocale ?? defaultLocale;
  return {
    summary: `${summary}\n\n${formatLaterAdditions(additions.map((m) => m.text), locale)}`,
    email: emailWithAdditions(email, additions, locale),
    additions,
  };
}

/**
 * Look again at the moment of sending: the night may have settled it, or given
 * the buyer to a teammate.
 */
export async function deliverIfStillOpen(
  queued: AgentAlert,
  send: (alert: AgentAlert) => Promise<void>,
): Promise<void> {
  if (!queued.conversationId) return send(queued);
  const [conversation] = await db
    .select({
      id: conversations.id,
      mode: conversations.mode,
      userId: conversations.userId,
    })
    .from(conversations)
    .where(eq(conversations.id, queued.conversationId))
    .limit(1);
  if (!conversation || conversation.mode === 'opted_out') return;
  const alert = { ...queued, userId: conversation.userId };
  // Reminders, and alerts held by v1.4, have no row to look up.
  if (!alert.alertId) return send(alert);
  const now = composeHeldAlert(
    alert,
    conversation.mode,
    await loadOpenThread(eq(conversations.id, conversation.id)),
  );
  if (!now) return;
  await send({ ...alert, summary: now.summary, email: now.email });
  await settleHeldAlert(conversation.id, alert.alertId, now.additions).catch(
    // It was sent; failing the job would send it again.
    (err: unknown) => console.error('[agent-alerts] could not settle', err),
  );
}

/** From now on the question is with the agent, and reminders count. */
async function settleHeldAlert(
  conversationId: string,
  alertId: string,
  additions: OpenMessage[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(messages)
      .set({ aiMeta: sql`${messages.aiMeta} - 'heldUntil'` })
      .where(
        and(
          eq(messages.conversationId, conversationId),
          sql`${messages.aiMeta}->>'alertId' = ${alertId}`,
        ),
      );
    if (additions.length > 0) {
      await tx.insert(messages).values({
        conversationId,
        direction: 'escalation_out',
        bodyText: additions.map((m) => m.text).join('\n'),
        aiMeta: {
          followUp: true,
          forwardedThrough: additions.at(-1)!.providerMessageId,
        },
      });
    }
    await tx
      .update(conversations)
      .set({ lastEscalatedAt: new Date() })
      .where(eq(conversations.id, conversationId));
  });
}

/**
 * Keep the provider id of a delivered alert. With it the agent can quote the
 * alert to answer that buyer, and a delivery failure Meta reports later can be
 * traced back to it.
 */
export async function recordAlertDelivered(
  alert: AgentAlert,
  providerMessageId: string,
): Promise<void> {
  if (!alert.conversationId) return;
  const [conversation] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, alert.conversationId),
        eq(conversations.userId, alert.userId),
      ),
    )
    .limit(1);
  if (!conversation) return;
  if (alert.alertId) {
    const updated = await db
      .update(messages)
      .set({
        aiMeta: sql`${messages.aiMeta} || ${JSON.stringify({ providerMessageId, email: alert.email })}::jsonb`,
      })
      .where(
        and(
          eq(messages.conversationId, conversation.id),
          sql`${messages.aiMeta}->>'alertId' = ${alert.alertId}`,
        ),
      )
      .returning({ id: messages.id });
    if (updated.length > 0) return;
  }
  await db.insert(messages).values({
    conversationId: conversation.id,
    direction: 'escalation_out',
    bodyText: alert.summary,
    aiMeta: { providerMessageId, email: alert.email },
  });
}
