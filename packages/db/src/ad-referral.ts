import { and, eq, isNull } from 'drizzle-orm';
import { db } from './client';
import { conversations, type AdReferral } from './schema';

/**
 * Attach a CTWA referral to a conversation. FIRST ad wins: the `IS NULL` guard
 * means a later ad click into the same thread cannot rewrite the ad that
 * originally produced the buyer, and makes the write idempotent under the
 * webhook's at-least-once delivery.
 *
 * Returns true when this call performed the write.
 */
export async function attachAdReferral(
  conversationId: string,
  referral: AdReferral,
): Promise<boolean> {
  try {
    const updated = await db
      .update(conversations)
      .set({ adReferral: referral })
      .where(and(eq(conversations.id, conversationId), isNull(conversations.adReferral)))
      .returning({ id: conversations.id });
    return updated.length > 0;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[ad-referral] attach failed', err);
    return false;
  }
}
