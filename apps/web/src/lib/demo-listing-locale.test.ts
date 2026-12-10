import { describe, it, expect } from 'vitest';
import { CATALOGUE_AR } from '@reeltor/db';
import { applyDemoListingLocaleCopy, applyDemoListingsLocaleCopy } from './demo-listing-locale';

describe('applyDemoListingLocaleCopy', () => {
  const seed = CATALOGUE_AR.listings[0]!;

  it('overlays English title/address/description without Spanish leakage', () => {
    const dbRow = {
      slug: seed.slug,
      addressPublicPart: seed.copy['es-AR'].addressPublicPart,
      descriptionLong: seed.copy['es-AR'].descriptionLong,
      neighborhood: seed.copy['es-AR'].neighborhood,
      amenities: seed.copy['es-AR'].amenities,
    };
    const en = applyDemoListingLocaleCopy(dbRow, 'en');
    expect(en.addressPublicPart).toBe(seed.copy.en.addressPublicPart);
    expect(en.descriptionLong).toBe(seed.copy.en.descriptionLong);
    expect(en.descriptionLong).not.toMatch(/corazón|luminoso en el/i);
    expect(en.amenities).toEqual(seed.copy.en.amenities);
  });

  it('overlays Portuguese copy', () => {
    const dbRow = {
      slug: seed.slug,
      addressPublicPart: seed.copy['es-AR'].addressPublicPart,
      descriptionLong: seed.copy['es-AR'].descriptionLong,
    };
    const pt = applyDemoListingLocaleCopy(dbRow, 'pt-BR');
    expect(pt.descriptionLong).toBe(seed.copy['pt-BR'].descriptionLong);
    expect(pt.descriptionLong).toMatch(/coração|luminoso no/i);
  });

  it('selects Spanish for es-AR', () => {
    const dbRow = {
      slug: seed.slug,
      descriptionLong: 'placeholder',
    };
    const es = applyDemoListingLocaleCopy(dbRow, 'es-AR');
    expect(es.descriptionLong).toBe(seed.copy['es-AR'].descriptionLong);
  });

  it('leaves unknown slugs unchanged', () => {
    const row = { slug: 'real-agent-listing', descriptionLong: 'keep me' };
    expect(applyDemoListingLocaleCopy(row, 'en').descriptionLong).toBe('keep me');
  });

  it('maps every catalogue listing for all launch locales', () => {
    const rows = CATALOGUE_AR.listings.map((l) => ({
      slug: l.slug,
      descriptionLong: 'es seed',
    }));
    for (const locale of ['es-AR', 'en', 'pt-BR'] as const) {
      const localized = applyDemoListingsLocaleCopy(rows, locale);
      for (let i = 0; i < localized.length; i++) {
        expect(localized[i]!.descriptionLong).toBe(
          CATALOGUE_AR.listings[i]!.copy[locale].descriptionLong,
        );
      }
    }
  });
});
