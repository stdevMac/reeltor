import { describe, expect, it } from 'vitest';
import { amenityLabels, getMessages, locales } from '../src/index';
import { AMENITY_KEYS, amenityKey } from '../src/amenities';

describe('amenities', () => {
  it('knows every button of the form in every language', () => {
    for (const locale of locales) {
      const labels: Record<string, string> = getMessages(locale).listings.amenity;
      for (const key of AMENITY_KEYS) {
        expect(amenityKey(labels[key]!), labels[key]).toBe(key);
      }
      expect(new Set(Object.values(labels)).size, locale).toBe(Object.keys(labels).length);
      expect(Object.keys(labels).filter((k) => k !== 'addCustom')).toEqual(AMENITY_KEYS);
    }
  });

  it('shows a buyer words in their language, whatever is stored', () => {
    expect(amenityLabels(['pool', 'ac', 'Quincho'], 'es-AR')).toEqual([
      'Pileta',
      'Aire acondicionado',
      'Quincho',
    ]);
    expect(amenityLabels(['Pileta', 'pool'], 'en')).toEqual(['Pool']);
    expect(amenityLabels(['pool'], 'pt')).toEqual(['Piscina']);
    expect(amenityLabels(null, 'en')).toEqual([]);
  });

  it('keeps the word the agent chose in the reader language', () => {
    expect(amenityLabels(['Alberca', 'Amueblado', 'aire acondicionado'], 'es-AR')).toEqual([
      'Alberca',
      'Amueblado',
      'aire acondicionado',
    ]);
    expect(amenityLabels(['Alberca', 'Pool', 'rooftop'], 'en')).toEqual(['Pool', 'Rooftop']);
  });

  it('never changes what a word means', () => {
    expect(amenityLabels(['Solarium', '24h Security', ' EV charging ', ''], 'en')).toEqual([
      'Solarium',
      '24h Security',
      'EV charging',
    ]);
  });
});
