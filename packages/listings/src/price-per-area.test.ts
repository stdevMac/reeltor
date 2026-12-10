import { describe, expect, it } from 'vitest';
import { computePricePerArea } from './price-per-area';
import { M2_TO_SQFT } from './markets';

describe('computePricePerArea', () => {
  it('returns null for non-sale operation types (rent/temporary)', () => {
    const base = { priceCents: 1_500_00, areaM2: 50, areaUnit: 'm2' as const };
    expect(computePricePerArea({ ...base, operationType: 'rent' })).toBeNull();
    expect(
      computePricePerArea({ ...base, operationType: 'temporary' }),
    ).toBeNull();
    expect(computePricePerArea({ ...base, operationType: null })).toBeNull();
    expect(
      computePricePerArea({ ...base, operationType: undefined }),
    ).toBeNull();
  });

  it('computes price ÷ m² for metric markets on a sale', () => {
    expect(
      computePricePerArea({
        priceCents: 280_000_00,
        areaM2: 78,
        areaUnit: 'm2',
        operationType: 'sale',
      }),
    ).toBe(Math.round(28_000_000 / 78));
  });

  it('computes price ÷ ft² for imperial markets on a sale', () => {
    expect(
      computePricePerArea({
        priceCents: 50_000_000,
        areaM2: 100,
        areaUnit: 'sqft',
        operationType: 'sale',
      }),
    ).toBe(Math.round(50_000_000 / (100 * M2_TO_SQFT)));
  });

  it('returns null when price is absent or non-positive', () => {
    expect(
      computePricePerArea({
        priceCents: null,
        areaM2: 50,
        areaUnit: 'm2',
        operationType: 'sale',
      }),
    ).toBeNull();
    expect(
      computePricePerArea({
        priceCents: 0,
        areaM2: 50,
        areaUnit: 'm2',
        operationType: 'sale',
      }),
    ).toBeNull();
  });

  it('returns null when area is absent or trivially small (<10)', () => {
    expect(
      computePricePerArea({
        priceCents: 1_000_000,
        areaM2: null,
        areaUnit: 'm2',
        operationType: 'sale',
      }),
    ).toBeNull();
    expect(
      computePricePerArea({
        priceCents: 1_000_000,
        areaM2: 9,
        areaUnit: 'm2',
        operationType: 'sale',
      }),
    ).toBeNull();
  });
});
