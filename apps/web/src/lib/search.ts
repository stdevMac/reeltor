import { listingLabel } from '@/lib/listing-label';
import { containsFolded, foldSearchText } from '@/lib/search-fold';
import { and, eq, or, desc, sql } from 'drizzle-orm';
import {
  aggregateRecordPredicate,
  visibleConversationsPredicate,
  db,
  listings,
  conversations,
  resolveWorkspaceScope,
} from '@reeltor/db';

export interface WorkspaceSearchHit {
  kind: 'listing' | 'conversation';
  id: string;
  label: string;
  /** False for a teammate's listing, which only opens in the company view. */
  own: boolean;
}

/**
 * Cross-entity quick-search for the ⌘K palette (R11). Scoped to the user.
 * Matches listings by address and conversation threads by buyer name —
 * the two "jump to a thing" cases. Structured lead filtering (budget /
 * beds / neighborhood) stays on the leads page; this is a navigator, not
 * a query builder.
 *
 * Returns [] for queries shorter than 2 chars so the palette keeps showing
 * its nav destinations for a bare "/" or single keystroke.
 */
export async function searchWorkspace(
  userId: string,
  rawQuery: string,
  limitPerKind = 5,
): Promise<WorkspaceSearchHit[]> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];
  const scope = await resolveWorkspaceScope(userId);
  const folded = foldSearchText(q);

  const [listingRows, convoRows] = await Promise.all([
    db
      .select({
        id: listings.id,
        userId: listings.userId,
        title: listings.title,
        addressFull: listings.addressFull,
        addressPublicPart: listings.addressPublicPart,
      })
      .from(listings)
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.isSample, false),
          or(
            containsFolded(listings.title, folded),
            containsFolded(listings.addressFull, folded),
            containsFolded(listings.addressPublicPart, folded),
          ),
        ),
      )
      .orderBy(desc(listings.createdAt))
      .limit(limitPerKind),
    db
      .select({
        id: conversations.id,
        buyerName: conversations.buyerName,
      })
      .from(conversations)
      // Left-join the linked listing so we can drop sample-listing threads
      // (L49): the onboarding sample is seeded active, and a friend who chats +
      // submits the contact form on a shared sample mints a promoted thread —
      // demo data must never pollute the agent's ⌘K palette. NULL listingId
      // (web-form contacts with no listing) stays visible.
      .leftJoin(listings, eq(listings.id, conversations.listingId))
      .where(
        and(
          await visibleConversationsPredicate(scope),
          // buyerName can be null for web-form contacts before a name is
          // captured; a null match excludes the row, which is fine.
          containsFolded(conversations.buyerName, folded),
          sql`(${listings.id} IS NULL OR ${listings.isSample} = false)`,
        ),
      )
      .orderBy(desc(conversations.lastMessageAt))
      .limit(limitPerKind),
  ]);

  const hits: WorkspaceSearchHit[] = [];
  for (const r of listingRows) {
    hits.push({
      kind: 'listing',
      id: r.id,
      label: listingLabel(r) ?? '',
      own: r.userId === userId,
    });
  }
  for (const r of convoRows) {
    hits.push({
      kind: 'conversation',
      id: r.id,
      label: r.buyerName ?? '',
      own: true,
    });
  }
  return hits;
}
