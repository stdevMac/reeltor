/** Deep links from the video gallery into the listing editor's video tab. */

export function videosEmptyCtaHref(
  locale: string,
  recentListingId: string | null,
): string {
  if (recentListingId) {
    return `/${locale}/app/listings/${recentListingId}?tab=video`;
  }
  return `/${locale}/app/listings/new`;
}

export function videoRetryHref(
  locale: string,
  listingId: string | null | undefined,
): string {
  if (listingId) {
    return `/${locale}/app/listings/${listingId}?tab=video`;
  }
  return `/${locale}/app/listings`;
}
