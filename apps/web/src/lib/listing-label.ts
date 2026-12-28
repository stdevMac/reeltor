/**
 * What the agent sees a listing called: their own title, else its address.
 * Dashboard only. Buyers see `publicListingTitle`, which never uses the title,
 * because an agent may have typed the exact address into it.
 */
export function listingLabel(listing: {
  title?: string | null;
  addressPublicPart?: string | null;
  addressFull?: string | null;
}): string | null {
  return (
    listing.title?.trim() || listing.addressPublicPart || listing.addressFull || null
  );
}
