import { describe, it, expect } from 'vitest';
import { CATALOGUE_AR } from '../src/demo/catalogue-ar';
import { resolveDemoListingCopy, WEB_LOCALES } from '../src/demo/market-catalogue';

// Allow latin letters incl. accents used in market slugs (e.g. público).
const SLUG_RE = /^[a-z0-9\u00C0-\u024F][a-z0-9\u00C0-\u024F-]{0,62}[a-z0-9\u00C0-\u024F]?$/i;

describe('CATALOGUE_AR', () => {
  it('has ~5 listings, all AR market, valid kebab slugs', () => {
    expect(CATALOGUE_AR.market).toBe('AR');
    expect(CATALOGUE_AR.listings.length).toBeGreaterThanOrEqual(4);
    for (const l of CATALOGUE_AR.listings) {
      expect(l.slug).toMatch(SLUG_RE);
      expect(l.status).toBe('active');
      expect(l.photos.length).toBeGreaterThan(0);
    }
  });

  it('ships explicit es-AR/en/pt-BR copy for every listing (no missing locale)', () => {
    for (const l of CATALOGUE_AR.listings) {
      for (const locale of WEB_LOCALES) {
        const copy = l.copy[locale];
        expect(copy, `${l.slug} missing ${locale}`).toBeTruthy();
        expect(copy.addressPublicPart.trim().length).toBeGreaterThan(0);
        expect(copy.descriptionLong.trim().length).toBeGreaterThan(20);
        expect(copy.neighborhood.trim().length).toBeGreaterThan(0);
        expect(copy.amenities.length).toBeGreaterThan(0);
      }
      // English must not equal Spanish (guards against accidental leakage).
      expect(l.copy.en.addressPublicPart).not.toBe(l.copy['es-AR'].addressPublicPart);
      expect(l.copy.en.descriptionLong).not.toBe(l.copy['es-AR'].descriptionLong);
      expect(l.copy['pt-BR'].descriptionLong).not.toBe(l.copy['es-AR'].descriptionLong);
    }
  });

  it('resolveDemoListingCopy selects exact locale copy', () => {
    const listing = CATALOGUE_AR.listings[0]!;
    expect(resolveDemoListingCopy(listing, 'en', 'es-AR').descriptionLong).toBe(
      listing.copy.en.descriptionLong,
    );
    expect(resolveDemoListingCopy(listing, 'pt-BR', 'es-AR').descriptionLong).toBe(
      listing.copy['pt-BR'].descriptionLong,
    );
    expect(resolveDemoListingCopy(listing, 'es-AR', 'es-AR').descriptionLong).toBe(
      listing.copy['es-AR'].descriptionLong,
    );
  });

  it('attaches es/en/pt videos to every listing, keyed to its own slug', () => {
    for (const l of CATALOGUE_AR.listings) {
      expect(l.videosByLang).toBeTruthy();
      for (const lang of ['es', 'en', 'pt'] as const) {
        expect(l.videosByLang?.[lang]).toBe(`seed/demo/ar/${l.slug}/${lang}.mp4`);
      }
    }
  });

  it('includes at least one rental with requisitos', () => {
    const rentals = CATALOGUE_AR.listings.filter((l) => l.rentalRequirements);
    expect(rentals.length).toBeGreaterThanOrEqual(1);
  });

  it('sets operationType to rent for the rental and sale for the rest', () => {
    const rentals = CATALOGUE_AR.listings.filter((l) => l.operationType === 'rent');
    const sales = CATALOGUE_AR.listings.filter((l) => l.operationType === 'sale');
    expect(rentals.length).toBe(1);
    expect(rentals[0]!.slug).toMatch(/alquiler/);
    expect(sales.length).toBe(CATALOGUE_AR.listings.length - 1);
  });

  it('defines weekly viewing availability', () => {
    expect(CATALOGUE_AR.availability.length).toBeGreaterThan(0);
    for (const w of CATALOGUE_AR.availability) {
      expect(w.weekday).toBeGreaterThanOrEqual(0);
      expect(w.weekday).toBeLessThanOrEqual(6);
      expect(w.endMinute).toBeGreaterThan(w.startMinute);
    }
  });
});
