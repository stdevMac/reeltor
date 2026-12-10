/**
 * Single shared completeness predicate for public agent profiles.
 * Incomplete profiles stay reachable (shareable link) but must not be indexed
 * or appear in the sitemap.
 */
export function isIndexableAgentProfile(input: {
  publicListingCount: number;
  contactEnabled: boolean;
  displayName: string | null;
}): boolean {
  return Boolean(
    input.displayName &&
      input.displayName.trim().length > 0 &&
      input.contactEnabled &&
      input.publicListingCount > 0,
  );
}
