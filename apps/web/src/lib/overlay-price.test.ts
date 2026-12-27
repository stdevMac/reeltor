import { describe, expect, it } from 'vitest';
import { buildOverlayArea } from './overlay-price';

describe('buildOverlayArea', () => {
  it('uses the unit buyers in the market expect', () => {
    expect(buildOverlayArea(100, 'AR')).toEqual({ sqm: 100 });
    expect(buildOverlayArea(100, 'US')).toEqual({ sqft: 1076 });
    expect(buildOverlayArea(null, 'US')).toEqual({});
  });
});
