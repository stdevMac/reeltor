import { describe, expect, it } from 'vitest';
import { FLYER_TEMPLATE, buildFlyerPosterInput, flyerHeadline } from './flyer';

describe('flyerHeadline', () => {
  it('localizes the tagline with the public area', () => {
    expect(flyerHeadline('es', 'Palermo')).toBe('Recién publicado en Palermo');
    expect(flyerHeadline('pt', 'Pinheiros')).toBe('Recém-lançado em Pinheiros');
    expect(flyerHeadline('en', 'Soho')).toBe('Just listed in Soho');
  });

  it('omits the area clause when none is given', () => {
    expect(flyerHeadline('en')).toBe('Just listed');
    expect(flyerHeadline('es')).toBe('Recién publicado');
  });
});

describe('buildFlyerPosterInput', () => {
  it('maps args into a FlyerInput with localized eyebrow + headline + template', () => {
    const input = buildFlyerPosterInput({
      lang: 'es',
      price: '$450,000',
      where: 'Palermo',
      addressPublic: 'Palermo',
      stats: { beds: 3, baths: 2, m2: 85 },
      description: 'x'.repeat(400),
      agentName: 'Mateo',
      agentEmail: 'm@x.com',
    });
    expect(FLYER_TEMPLATE).toBe('listing_sheet');
    expect(input.eyebrow).toBe('RECIÉN PUBLICADO');
    expect(input.headline).toBe('Recién publicado en Palermo');
    expect(input.price).toBe('$450,000');
    expect(input.lang).toBe('es');
    expect(input.agentEmail).toBe('m@x.com');
    // description is truncated for the dense sheet
    expect(input.description!.length).toBeLessThanOrEqual(160);
  });
});

it('names a place in the headline only when there is one', () => {
  const base = { lang: 'es' as const, addressPublic: 'Departamento en Palermo' };
  expect(buildFlyerPosterInput(base).headline).toBe('Recién publicado');
  expect(buildFlyerPosterInput({ ...base, where: 'Palermo' })).toMatchObject({
    headline: 'Recién publicado en Palermo',
    addressPublic: 'Departamento en Palermo',
  });
});
