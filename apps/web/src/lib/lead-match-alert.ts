/** Minimum score that counts as a "strong" match for the publish alert. */
export const STRONG_MATCH_MIN = 60;

export interface LeadMatchScore {
  leadId: string;
  score: number;
}

export interface LeadMatchAlert {
  kind: 'lead_matches_listing';
  data: { count: number; listingId: string };
}

/**
 * Pure decision for the property-match alert. Silent when matching is not on
 * the plan, or when no lead scores at or above STRONG_MATCH_MIN.
 */
export function buildLeadMatchAlert(input: {
  matches: LeadMatchScore[];
  listingId: string;
  matchingEnabled: boolean;
}): LeadMatchAlert | null {
  if (!input.matchingEnabled) return null;
  const count = input.matches.filter((m) => m.score >= STRONG_MATCH_MIN).length;
  if (count === 0) return null;
  return {
    kind: 'lead_matches_listing',
    data: { count, listingId: input.listingId },
  };
}

/** Stable once-per-listing-per-UTC-day dedupe key. */
export function leadMatchDedupeKey(listingId: string, at: Date): string {
  const day = at.toISOString().slice(0, 10);
  return `listing:${listingId}:matches:${day}`;
}
