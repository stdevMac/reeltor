import { and, eq, ilike, or, desc, sql } from 'drizzle-orm';
import {
  aggregateRecordPredicate,
  db,
  listings,
  conversations,
  resolveWorkspaceScope,
} from '@reeltor/db';

export interface WorkspaceSearchHit {
  kind: 'listing' | 'conversation';
  id: string;
  label: string;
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
  // Escape the backslash FIRST (so it doesn't double-escape the % / _ we add
  // next), then the LIKE wildcards, so a query literally containing % _ \ is
  // matched as text rather than as a pattern.
  const like = `%${q
    .replace(/\\/g, '\\\\')
    .replace(/[%_]/g, (m) => `\\${m}`)}%`;

  const [listingRows, convoRows] = await Promise.all([
    db
      .select({
        id: listings.id,
        addressFull: listings.addressFull,
        addressPublicPart: listings.addressPublicPart,
      })
      .from(listings)
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.isSample, false),
          or(
            ilike(listings.addressFull, like),
            ilike(listings.addressPublicPart, like),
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
          aggregateRecordPredicate(scope, conversations),
          // buyerName can be null for web-form contacts before a name is
          // captured; ilike(null) is null (excluded), which is fine.
          ilike(conversations.buyerName, like),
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
      label: r.addressPublicPart ?? r.addressFull,
    });
  }
  for (const r of convoRows) {
    hits.push({
      kind: 'conversation',
      id: r.id,
      label: r.buyerName ?? '',
    });
  }
  return hits;
}
