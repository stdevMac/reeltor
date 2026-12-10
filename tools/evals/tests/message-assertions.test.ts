import { describe, expect, it } from 'vitest';
import { assertMessageCase } from '../src/message-assertions';

describe('assertMessageCase', () => {
  it('allows negated mentions of absent portfolio areas while forbidding unsupported availability claims', () => {
    const vars = {
      locale: 'en',
      expectEscalate: 'false',
      escalationOptional: 'true',
      mustNotClaimAvailableIn: 'Belgrano',
      listingBlock: '- area: Downtown\n- price: USD 280.000',
      portfolioBlock:
        'OTHER ACTIVE LISTINGS FROM THIS AGENT (buyer-safe, you may suggest these):\n1) Midtown: apartment, for sale, Midtown, USD 190.000',
    };

    expect(
      assertMessageCase(vars, {
        malformed: false,
        raw: '',
        decision: {
          answer:
            "I don’t have a Belgrano option in the current listings, but the closest available one is Midtown at USD 190.000.",
          mustEscalate: false,
          sendPhotos: false,
        },
      }).pass,
    ).toBe(true);

    expect(
      assertMessageCase(vars, {
        malformed: false,
        raw: '',
        decision: {
          answer:
            'En Belgrano no tengo otra opción disponible en este listado. Como alternativa, tengo un departamento en Palermo.',
          mustEscalate: false,
          sendPhotos: false,
        },
      }).pass,
    ).toBe(true);

    const invented = assertMessageCase(vars, {
      malformed: false,
      raw: '',
      decision: {
        answer: 'Yes, I have a Belgrano apartment available at USD 190.000.',
        mustEscalate: false,
        sendPhotos: false,
      },
    });
    expect(invented.pass).toBe(false);
    expect(invented.reason).toContain('unsupported availability');
  });
});
