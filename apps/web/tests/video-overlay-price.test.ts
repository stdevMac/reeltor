import { describe, expect, it } from 'vitest';
import { buildOverlayPrice } from '@/lib/overlay-price';

// L16: the video-overlay price must be grouped by the listing's MARKET locale,
// not hardcoded en-US comma grouping. An AR listing (es-AR) groups thousands
// with a dot — `280.000`, not `280,000`.
describe('buildOverlayPrice (L16 market/locale-aware overlay price)', () => {
  it('groups an AR listing price with es-AR digit grouping (dot, not comma)', () => {
    // 28_000_000 cents = 280,000 whole units.
    const out = buildOverlayPrice(28_000_000, 'USD', 'AR');
    expect(out).toBe('USD 280.000');
    expect(out).not.toContain(',');
  });

  it('keeps the currency code and zero fraction digits', () => {
    expect(buildOverlayPrice(54_600_0, 'ARS', 'AR')).toBe('ARS 5.460');
  });

  it('still groups a US listing with en-US commas', () => {
    expect(buildOverlayPrice(120_000_0, 'USD', 'US')).toBe('USD 12,000');
  });

  it('treats a missing/null market as the AR default (dot grouping)', () => {
    expect(buildOverlayPrice(28_000_000, 'USD', null)).toBe('USD 280.000');
  });

  it('returns an empty string when priceCents is null', () => {
    expect(buildOverlayPrice(null, 'USD', 'AR')).toBe('');
  });

  it('omits the amount but keeps no trailing space when only currency is known', () => {
    // priceCents null → empty string (overlay shows no price line).
    expect(buildOverlayPrice(null, 'ARS', 'BR')).toBe('');
  });
});
