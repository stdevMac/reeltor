import { and, eq, or, sql } from 'drizzle-orm';
import {
  conversations,
  db,
  jobOutbox,
  loadViewingNotice,
  messages,
  users,
} from '@reeltor/db';
import { messageKind } from '@reeltor/db/message-kind';
import { defaultLocale, getMessages, isLocale, type Locale } from '@reeltor/i18n';
import type { MetaDeliveryFailure } from '@reeltor/messaging';
import {
  notifyEscalation,
  notifyViewingNotice,
  type ViewingNoticeKind,
} from '@reeltor/storage-notify';
import { publicOrigin } from '@/lib/public-url';

/** Meta: "Message failed to send because more than 24 hours have passed". */
const OUTSIDE_WINDOW_CODE = 131047;

/**
 * Meta accepted the send but could not deliver it. Flag the stored message so
 * the inbox stops showing it as sent, and email the agent, except about what they
 * sent from the inbox themselves, where they see it. The message says whose it
 * is: agents can share one number, so its owner need not be the sender.
 */
export async function recordWaDeliveryFailure(
  failure: MetaDeliveryFailure,
): Promise<void> {
  const patch = {
    delivery: 'failed',
    deliveryState: 'failed',
    errorCode:
      failure.code === OUTSIDE_WINDOW_CODE
        ? 'outside_window'
        : failure.code !== null
          ? `meta_${failure.code}`
          : 'provider_rejected',
  };
  const rows = await db
    .update(messages)
    .set({
      aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, messages.conversationId),
        or(
          eq(messages.waMessageId, failure.providerMessageId),
          sql`${messages.aiMeta}->>'providerMessageId' = ${failure.providerMessageId}`,
        ),
        // Meta repeats webhooks; the second one must not email again.
        sql`${messages.aiMeta}->>'deliveryState' IS DISTINCT FROM 'failed'`,
      ),
    )
    .returning({
      userId: conversations.userId,
      direction: messages.direction,
      waMessageId: messages.waMessageId,
      aiMeta: messages.aiMeta,
      bodyText: messages.bodyText,
      conversationId: messages.conversationId,
      buyerName: conversations.buyerName,
    });

  if (rows.length === 0) {
    await failViewingAlert(failure.providerMessageId, patch.errorCode);
  }
  for (const row of rows) {
    const { source, deliveryKey, notificationText } = row.aiMeta ?? {};
    const viewingId = /^wa-viewing:([^:]+):/.exec(String(deliveryKey))?.[1];
    if (source === 'viewing_notification' && viewingId) {
      const [own] = await db
        .select({ id: jobOutbox.id })
        .from(jobOutbox)
        .where(
          and(
            eq(jobOutbox.topic, 'viewing-notification'),
            eq(jobOutbox.dedupeKey, `viewing-decision_${viewingId}_cancelled`),
            sql`${jobOutbox.payload}->'notification'->>'cancelReason' = 'buyer'`,
          ),
        )
        .limit(1);
      // The buyer cancelled it, and saw that it was done.
      if (own && String(deliveryKey).endsWith(':cancelled')) continue;
      await emailAboutViewing(
        viewingId,
        'buyer_not_told',
        row.bodyText ?? String(notificationText ?? ''),
      );
      continue;
    }
    const kind = messageKind(row);
    if (kind === 'agent_alert') {
      const email = row.aiMeta?.email as AlertEmail | undefined;
      await emailAboutThread(row, () => email ?? { said: null, note: null });
    }
    if (kind === 'ai' || kind === 'holding' || kind === 'agent_phone') {
      await emailAboutThread(row, (locale) => ({
        said: null,
        note: getMessages(locale).waCommand.buyerNotReached.replace(
          '{text}',
          () => row.bodyText ?? '',
        ),
      }));
    }
  }
}

/** What the worker stores with an alert, in `aiMeta.email`. */
type AlertEmail = { said: string | null; note: string | null };

async function emailAboutThread(
  row: {
    userId: string;
    conversationId: string;
    buyerName: string | null;
  },
  say: (locale: Locale) => AlertEmail,
): Promise<void> {
  const [agent] = await db
    .select({ email: users.email, name: users.name, locale: users.locale })
    .from(users)
    .where(eq(users.id, row.userId))
    .limit(1);
  if (!agent?.email) return;
  const locale = isLocale(agent.locale) ? agent.locale : defaultLocale;
  await notifyEscalation({
    to: agent.email,
    agentDisplayName: agent.name ?? '',
    agentLocale: locale,
    buyerName: row.buyerName,
    ...say(locale),
    inboxHref: `${publicOrigin()}/${locale}/app/inbox/${row.conversationId}`,
  });
}

async function emailAboutViewing(
  viewingId: string,
  kind: ViewingNoticeKind,
  undelivered?: string,
): Promise<void> {
  const facts = await loadViewingNotice(viewingId);
  if (!facts?.email) return;
  await notifyViewingNotice({
    ...facts,
    to: facts.email,
    kind,
    appUrl: publicOrigin(),
    undelivered,
  });
}

const VIEWING_ALERTS: Record<string, ViewingNoticeKind> = {
  agent_new_request: 'request',
  agent_reminder: 'reminder',
  agent_outcome_prompt: 'outcome',
};

/** Viewing alerts for the agent live in the outbox, not in a buyer's thread. */
async function failViewingAlert(
  providerMessageId: string,
  errorCode: string,
): Promise<void> {
  const delivery = sql`${jobOutbox.payload}->'agentDelivery'`;
  const [row] = await db
    .update(jobOutbox)
    .set({
      payload: sql`jsonb_set(${jobOutbox.payload}, '{agentDelivery}', ${delivery} || ${JSON.stringify(
        { undeliveredCode: errorCode },
      )}::jsonb)`,
    })
    .where(
      and(
        eq(jobOutbox.topic, 'viewing-notification'),
        sql`${delivery}->>'providerMessageId' = ${providerMessageId}`,
        sql`${delivery}->>'undeliveredCode' IS NULL`,
      ),
    )
    .returning({ payload: jobOutbox.payload });
  const payload = row?.payload as
    | {
        email?: unknown;
        notification?: { kind?: string; viewingId?: string };
        agentDelivery?: { undelivered?: string };
      }
    | undefined;
  const { kind, viewingId } = payload?.notification ?? {};
  if (!kind || !viewingId) return;
  const notice = VIEWING_ALERTS[kind];
  if (!notice) {
    // It said that the buyer was not told, and with which words.
    await emailAboutViewing(
      viewingId,
      'buyer_not_told',
      payload?.agentDelivery?.undelivered,
    );
  } else if (!payload?.email) {
    // A new request already went out by email next to the WhatsApp message.
    await emailAboutViewing(viewingId, notice);
  }
}
