import { and, eq, inArray, type SQL } from 'drizzle-orm';
import type { FieldVisibility, Listing, listings } from '@reeltor/db';

export const PUBLIC_FIELDS = [
  'addressFull',
  'addressPublicPart',
  'operationType',
  'priceCents',
  'currency',
  'beds',
  'baths',
  'm2',
  'm2Covered',
  'fees',
  'propertyType',
  'neighborhood',
  'parkingSpots',
  'floor',
  'age',
  'orientation',
  'disposition',
  'amenities',
  'descriptionLong',
  'notes',
] as const;

export type PublicFieldName = (typeof PUBLIC_FIELDS)[number];

export const DEFAULT_FIELD_VISIBILITY: Readonly<Record<PublicFieldName, 'public' | 'private'>> = {
  addressFull: 'private',
  addressPublicPart: 'public',
  operationType: 'public',
  priceCents: 'public',
  currency: 'public',
  beds: 'public',
  baths: 'public',
  m2: 'public',
  m2Covered: 'public',
  fees: 'public',
  propertyType: 'public',
  neighborhood: 'public',
  parkingSpots: 'public',
  floor: 'public',
  age: 'private',
  orientation: 'public',
  disposition: 'public',
  amenities: 'public',
  descriptionLong: 'public',
  notes: 'private',
};

export function isFieldPublic(
  field: PublicFieldName,
  override: FieldVisibility | null | undefined,
): boolean {
  return (
    (override?.[field] ?? DEFAULT_FIELD_VISIBILITY[field]) === 'public'
  );
}

export const PUBLISHABLE_STATUSES = ['active', 'pending', 'sold', 'rented'] as const;
export type PublishableStatus = (typeof PUBLISHABLE_STATUSES)[number];

export function isPublishable(status: string): status is PublishableStatus {
  return (PUBLISHABLE_STATUSES as readonly string[]).includes(status);
}

// Public page visibility: an explicitly published listing whose business
// status is allowed to have an archive/detail page. This can include sold or
// rented rows; it does not imply the listing should capture new leads.
export function isPublicListingVisible(
  listing: Pick<Listing, 'isSample' | 'isDemo' | 'status' | 'isPublished'>,
): boolean {
  return (
    listing.isPublished === true &&
    listing.isSample !== true &&
    listing.isDemo !== true &&
    isPublishable(listing.status)
  );
}

// Single source of truth for "may this listing be served on a public or
// lead-generating surface?" (public listing chat, public booking, ⌘K search,
// leads CRM, analytics beacons). Onboarding seeds exactly one `is_sample`
// listing per user so the dashboard is never empty; samples and any
// non-`active` row (draft/pending/sold/rented/held) must never reach a
// visitor or spawn a real lead. There is no soft-delete column on `listings`,
// so deletion is hard and needs no check here.
export function isPubliclyServeable(
  listing: Pick<Listing, 'isSample' | 'isDemo' | 'status' | 'isPublished'>,
): boolean {
  return (
    listing.isPublished === true &&
    listing.isSample !== true &&
    listing.isDemo !== true &&
    listing.status === 'active'
  );
}

// Drizzle condition mirroring `isPubliclyServeable`, for use inside
// `.where(and(...))`. Pass the `listings` table (or an alias of it) so callers
// can compose it with their own user/slug filters.
export function excludeSamplesAndDrafts(table: typeof listings): SQL {
  return and(
    eq(table.isPublished, true),
    eq(table.isSample, false),
    eq(table.isDemo, false),
    eq(table.status, 'active'),
  )!;
}

/** Drizzle condition mirroring `isPublicListingVisible` (includes sold/rented archives). */
export function publicListingVisibleSql(table: typeof listings): SQL {
  return and(
    eq(table.isPublished, true),
    eq(table.isSample, false),
    eq(table.isDemo, false),
    inArray(table.status, [...PUBLISHABLE_STATUSES]),
  )!;
}
