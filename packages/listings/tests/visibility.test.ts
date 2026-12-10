import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FIELD_VISIBILITY,
  PUBLIC_FIELDS,
  type PublicFieldName,
} from '../src/visibility';

// RISK-3 regression guard. If somebody adds a new column to the listings
// schema and threads it through PUBLIC_FIELDS without first deciding the
// default visibility, all existing listings would expose the new column
// on the next deploy. These tests pin the projection so any future field
// requires an explicit, reviewed decision recorded here.

// Fields that have been individually reviewed and intentionally default
// to 'public'. Adding a new entry must be a deliberate edit AND show up
// in the diff so a reviewer can challenge it. Anything in PUBLIC_FIELDS
// but missing here is treated as a leak.
const REVIEWED_PUBLIC_DEFAULTS = new Set<PublicFieldName>([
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
  'orientation',
  'disposition',
  'amenities',
  'descriptionLong',
]);

// Fields that should never default to public (PII or operator-only data).
const REVIEWED_PRIVATE_DEFAULTS = new Set<PublicFieldName>([
  'addressFull',
  'age',
  'notes',
]);

describe('PUBLIC_FIELDS visibility defaults', () => {
  it('every PUBLIC_FIELDS entry has a recorded default visibility', () => {
    for (const f of PUBLIC_FIELDS) {
      const defaultValue = DEFAULT_FIELD_VISIBILITY[f];
      expect(defaultValue, `field ${f} has no default visibility`).toBeDefined();
      expect(['public', 'private']).toContain(defaultValue);
    }
  });

  it('any new field must be explicitly reviewed in this test', () => {
    // Union of explicit decisions. If a new field is added to
    // PUBLIC_FIELDS without updating REVIEWED_* above, this test fails.
    const reviewed = new Set<PublicFieldName>([
      ...REVIEWED_PUBLIC_DEFAULTS,
      ...REVIEWED_PRIVATE_DEFAULTS,
    ]);
    for (const f of PUBLIC_FIELDS) {
      expect(
        reviewed.has(f),
        `field "${f}" is in PUBLIC_FIELDS but has not been reviewed. ` +
          `Add it to REVIEWED_PUBLIC_DEFAULTS or REVIEWED_PRIVATE_DEFAULTS ` +
          `in packages/listings/tests/visibility.test.ts so the visibility ` +
          `decision is captured in code review.`,
      ).toBe(true);
    }
  });

  it('reviewed-public fields match DEFAULT_FIELD_VISIBILITY', () => {
    for (const f of REVIEWED_PUBLIC_DEFAULTS) {
      expect(DEFAULT_FIELD_VISIBILITY[f]).toBe('public');
    }
  });

  it('reviewed-private fields match DEFAULT_FIELD_VISIBILITY', () => {
    for (const f of REVIEWED_PRIVATE_DEFAULTS) {
      expect(DEFAULT_FIELD_VISIBILITY[f]).toBe('private');
    }
  });
});
