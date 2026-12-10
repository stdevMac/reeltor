import { describe, expect, it } from 'vitest';
import {
  GENERIC_QUALIFICATION_SCHEMA,
  QUALIFICATION_SCHEMAS,
  getQualificationSchema,
  mergeQualificationQuestions,
} from './qualification';
import { MARKET_CODES } from './markets';

describe('qualification registry', () => {
  it('is keyed by MarketCode and has no key outside MARKET_CODES', () => {
    for (const code of Object.keys(QUALIFICATION_SCHEMAS)) {
      expect(MARKET_CODES).toContain(code);
    }
  });

  it('AR is the first fully-populated entry', () => {
    const ar = getQualificationSchema('AR');
    const keys = ar.questions.map((q) => q.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'barrio',
        'ambientes',
        'presupuesto',
        'apto_credito',
        'plazo',
      ]),
    );
    expect(ar.rental.suggestedGuarantees).toEqual([
      'garantia_propietaria',
      'finaer',
      'seguro_caucion',
      'garante_personal',
    ]);
    // Presentment order follows MARKET_PROFILES.AR.priceCurrencies.
    expect(ar.presentment.currencies).toEqual(['USD', 'ARS']);
    expect(ar.taxIdentity).toEqual({ key: 'cuit', pattern: '^\\d{2}-?\\d{8}-?\\d$' });
  });

  it('a market with no entry falls back to the generic schema, never to AR', () => {
    const uk = getQualificationSchema('UK');
    expect(uk.questions.map((q) => q.key)).toEqual(
      GENERIC_QUALIFICATION_SCHEMA.questions.map((q) => q.key),
    );
    expect(uk.questions.some((q) => q.key === 'apto_credito')).toBe(false);
    // Currency presentment still follows the market profile, not AR.
    expect(uk.presentment.currencies).toEqual(['GBP']);
  });

  it('BR and ES are real entries, not AR copies', () => {
    expect(getQualificationSchema('BR').rental.suggestedGuarantees).toContain('fiador');
    expect(getQualificationSchema('ES').rental.suggestedGuarantees).toContain('aval_bancario');
  });

  it('a null market resolves to the generic schema', () => {
    expect(getQualificationSchema(null).questions.length).toBeGreaterThan(0);
  });

  it('merge keeps registry defaults for unknown stored keys and honours enabled/label overrides', () => {
    const merged = mergeQualificationQuestions('AR', [
      { key: 'ambientes', label: 'Cuántos ambientes buscás?', enabled: false },
      { key: 'not_a_real_key', label: 'x', enabled: true },
    ]);
    const ambientes = merged.find((q) => q.key === 'ambientes')!;
    expect(ambientes.enabled).toBe(false);
    expect(ambientes.label).toBe('Cuántos ambientes buscás?');
    expect(merged.some((q) => q.key === 'not_a_real_key')).toBe(false);
    expect(merged.find((q) => q.key === 'barrio')!.enabled).toBe(true);
  });

  it('merge on a null stored list returns the registry defaults untouched', () => {
    expect(mergeQualificationQuestions('AR', null)).toEqual(
      getQualificationSchema('AR').questions,
    );
  });
});
