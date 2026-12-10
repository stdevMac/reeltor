import { and, eq, lt } from 'drizzle-orm';
import { conversations, db } from '@reeltor/db';

const PURGE_AFTER_DAYS = 14;

/**
 * Deletes never-identified web chat sessions idle beyond the window.
 *
 * Privacy + table hygiene: anonymous on-listing chats that never shared a
 * contact (pending_contact still true) are discarded after 14 idle days.
 * Promoted threads (pending_contact=false — a real lead) are kept forever, as
 * are WhatsApp conversations. The messages FK cascades, so child rows go too.
 */
export async function purgeStaleWebChats(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(conversations)
    .where(
      and(
        eq(conversations.channel, 'web'),
        eq(conversations.pendingContact, true),
        lt(conversations.lastMessageAt, cutoff),
      ),
    )
    .returning({ id: conversations.id });
  return deleted.length;
}
