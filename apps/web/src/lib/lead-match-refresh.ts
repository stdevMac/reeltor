import { eq } from 'drizzle-orm';
import { createNotification, db, listings } from '@reeltor/db';
import { rankLeadsForListing } from '@reeltor/listings';
import { buildLeadMatchAlert, leadMatchDedupeKey } from './lead-match-alert';

/**
 * Re-score the agent's leads after a listing is created, published or changed
 * in a way the score depends on. With `alert`, also tell the agent about strong
 * matches. Never throws: saving a listing must not fail over this.
 */
export async function refreshListingMatches(
  userId: string,
  listingId: string,
  opts: { alert?: boolean } = {},
): Promise<void> {
  try {
    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listingId))
      .limit(1);
    if (!listing) return;
    const ranked = await rankLeadsForListing(userId, listing, {
      limit: 25,
      persist: true,
    });
    if (!opts.alert) return;
    const alert = buildLeadMatchAlert({
      matches: ranked.map((r) => ({ leadId: r.lead.id, score: r.score })),
      listingId,
      matchingEnabled: true,
    });
    if (!alert) return;
    await createNotification({
      userId,
      kind: alert.kind,
      data: alert.data,
      dedupeKey: leadMatchDedupeKey(listingId, new Date()),
    });
  } catch (err) {
    console.error(
      '[refreshListingMatches] failed',
      err instanceof Error ? err.message : err,
    );
  }
}

/** The listing fields that scoreLeadAgainstListing reads. */
const SCORED_FIELDS = [
  'priceCents',
  'currency',
  'beds',
  'baths',
  'neighborhood',
  'addressPublicPart',
  'addressFull',
] as const;

type ScoredFields = Partial<
  Record<(typeof SCORED_FIELDS)[number], string | number | null>
>;

export function matchFieldsChanged(
  before: ScoredFields,
  after: ScoredFields,
): boolean {
  return SCORED_FIELDS.some(
    (field) =>
      after[field] !== undefined && after[field] !== (before[field] ?? null),
  );
}
