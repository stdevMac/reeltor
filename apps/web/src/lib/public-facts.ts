import { isFieldPublic } from '@reeltor/listings';
import type { listings } from '@reeltor/db';

type Row = typeof listings.$inferSelect;

const HIDEABLE = [
  'operationType',
  'addressPublicPart',
  'neighborhood',
  'propertyType',
  'priceCents',
  'beds',
  'baths',
  'm2',
  'amenities',
  'descriptionLong',
] as const satisfies readonly (keyof Row)[];

/**
 * Blanks the fields the agent marked private. Videos, posts and flyers are
 * handed to strangers, so they follow the same rule as the listing page.
 */
export function publicFacts<T extends Pick<Row, 'fieldVisibility'>>(row: T): T {
  const hidden = HIDEABLE.filter(
    (field) => field in row && !isFieldPublic(field, row.fieldVisibility),
  );
  return { ...row, ...Object.fromEntries(hidden.map((field) => [field, null])) };
}
