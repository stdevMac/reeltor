import { and, eq } from 'drizzle-orm';
import { conversations, db, messages } from '@reeltor/db';
import { webChatChannel, webSessionIdFromJid } from '@reeltor/messaging';
import type { ViewingNotification } from '@reeltor/scheduling';
import { threadOfViewing } from './viewing-buyer-sender';
import { deliverWithViewingAuthority } from './viewing-delivery-authority';
import { buyerViewingMessage } from './viewing-notify-subscriber';

/**
 * Buyers who booked from the website chat read the answer there. This needs no
 * messaging transport, so it also covers installs without WhatsApp and buyers
 * who never left a phone. Safe to repeat: the message key is unique per thread.
 */
export async function postViewingNoticeToWebChat(
  notification: ViewingNotification,
  publish: (channel: string, message: string) => Promise<unknown>,
): Promise<void> {
  const notice = buyerViewingMessage(notification);
  if (!notice?.conversationId) return;
  const { conversationId, deliveryKey, text } = notice;

  await deliverWithViewingAuthority(notification, async () => {
    const [conv] = await db
      .select({ buyerJid: conversations.buyerJid, mode: conversations.mode })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          threadOfViewing(notification.viewingId, notification.userId),
        ),
      )
      .limit(1);
    if (!conv?.buyerJid.startsWith('web:') || conv.mode === 'opted_out') return;

    const [posted] = await db
      .insert(messages)
      .values({
        conversationId,
        direction: 'out',
        senderJid: null,
        bodyText: text,
        waMessageId: `web:${deliveryKey}`,
        // Not `viewing`: that flag counts against the session's reply limit.
        aiMeta: { source: 'web_chat', viewingNotice: true },
      })
      .onConflictDoNothing()
      .returning();
    const sessionId = webSessionIdFromJid(conv.buyerJid);
    if (!posted || !sessionId) return;
    await db
      .update(conversations)
      .set({ lastMessageAt: posted.createdAt })
      .where(eq(conversations.id, conversationId));
    // An open chat shows it at once; any other reads it from the history.
    await publish(
      webChatChannel(sessionId),
      JSON.stringify({
        id: posted.id,
        direction: 'out',
        bodyText: text,
        media: null,
        source: 'web_chat',
        createdAt: posted.createdAt.toISOString(),
      }),
    ).catch(() => {});
  });
}
