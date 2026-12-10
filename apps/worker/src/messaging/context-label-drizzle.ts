/**
 * Per-buyer context label for escalation summaries.
 *
 * Resolves "the listing this buyer is asking about" by looking up the
 * conversation row's listingId, then loading that listing's public-area
 * label. Uses the shared resolveConversationListing helper (KB-8) so the
 * single-listing fallback and >1-listing disambiguation match the AI lookup
 * exactly. When the listing is ambiguous (no anchor + >1 active listing) the
 * helper returns null and so does this label resolver.
 */
import { and, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  conversations,
  db,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { resolveConversationListing } from './listing-anchor';

export function createDrizzleContextLabel(
  userId: string,
): (buyerJid: string) => Promise<string | null> {
  return async (buyerJid: string): Promise<string | null> => {
    const scope = await resolveWorkspaceScope(userId);
    const [conv] = await db
      .select({ listingId: conversations.listingId })
      .from(conversations)
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    if (!conv) return null;

    const listing = await resolveConversationListing(userId, conv.listingId);
    if (!listing) return null;

    const part = listing.addressPublicPart?.trim();
    if (part && part.length > 0) return part;
    return listing.slug;
  };
}
