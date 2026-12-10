const PROP_LABEL: Record<string, string> = {
  apartment: 'Apartment',
  house: 'House',
  ph: 'PH',
  land: 'Land',
  office: 'Office',
  commercial: 'Commercial',
  warehouse: 'Warehouse',
};

const prettifySlug = (s: string) =>
  s
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/**
 * Returns a safe public title for a listing.
 *
 * Priority:
 *   1. `addressPublicPart` — agent-curated public part (e.g. "Av. del Libertador 500")
 *   2. "<PropType> in <neighborhood>" — generic but informative
 *   3. `neighborhood` alone — when no property type
 *   4. prettified slug — last resort, never the raw slug
 *
 * NEVER uses `addressFull` (private field — must not appear on public surfaces).
 */
export function publicListingTitle(l: {
  addressPublicPart?: string | null;
  neighborhood?: string | null;
  propertyType?: string | null;
  slug: string;
}): string {
  if (l.addressPublicPart?.trim()) return l.addressPublicPart.trim();
  if (l.neighborhood && l.propertyType)
    return `${PROP_LABEL[l.propertyType] ?? l.propertyType} in ${l.neighborhood}`;
  if (l.neighborhood) return l.neighborhood;
  return prettifySlug(l.slug);
}
