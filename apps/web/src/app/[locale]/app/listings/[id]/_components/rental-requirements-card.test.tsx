import { describe, expect, it } from 'vitest';
import { getQualificationSchema } from '@reeltor/listings/qualification';

describe('rental guarantee suggestions come from the registry', () => {
  it('covers every market the app can be set to, not just AR/BR/UAE/US', () => {
    for (const market of ['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK'] as const) {
      const suggested = getQualificationSchema(market).rental.suggestedGuarantees;
      expect(suggested.length).toBeGreaterThan(0);
    }
  });

  it('does not hand a Spanish agent Argentine guarantees', () => {
    expect(getQualificationSchema('ES').rental.suggestedGuarantees).not.toContain(
      'garantia_propietaria',
    );
  });
});
