import { describe, it, expect } from 'vitest';
import {
  detectViewingIntent,
  hasRecentViewingIntent,
  hasViewingIntentWithAnswerableFactAsk,
  shouldDeferViewingShortCircuit,
} from '../src/detect-viewing-intent';

describe('detectViewingIntent', () => {
  it('matches EN/ES/PT viewing phrases', () => {
    expect(detectViewingIntent('can I see the apartment?')).toBe(true);
    expect(detectViewingIntent('quiero visitar el depto')).toBe(true);
    expect(detectViewingIntent('mi esposa y yo queremos verlo el viernes')).toBe(true);
    expect(detectViewingIntent('posso agendar uma visita?')).toBe(true);
    expect(detectViewingIntent('what is the price?')).toBe(false);
    expect(detectViewingIntent('can I see the photos?')).toBe(false);
    expect(detectViewingIntent('can I see the images?')).toBe(false);
    expect(detectViewingIntent('me mandás fotos y quiero visitar el martes')).toBe(
      true,
    );
  });

  it('detects recent viewing context for terse scheduling follow-ups', () => {
    expect(
      hasRecentViewingIntent([
        { who: 'buyer', text: 'bien, me gustó mucho todo, podemos coordinar una visita el viernes?' },
        { who: 'ai', text: 'Dejame consultarlo.' },
      ]),
    ).toBe(true);
    expect(
      hasRecentViewingIntent([
        { who: 'buyer', text: 'tiene cochera?' },
        { who: 'ai', text: 'Sí, tiene una cochera.' },
      ]),
    ).toBe(false);
  });

  it('separates pure viewing requests from mixed viewing + fact questions', () => {
    expect(hasViewingIntentWithAnswerableFactAsk('quiero visitar el martes')).toBe(false);
    expect(
      hasViewingIntentWithAnswerableFactAsk('quería saber el precio y si se puede visitar'),
    ).toBe(true);
    expect(hasViewingIntentWithAnswerableFactAsk('can I visit, and what is the price?')).toBe(
      true,
    );
  });

  it('defers the viewing short-circuit for photo, price, confidential, and human asks', () => {
    expect(shouldDeferViewingShortCircuit('can I see the photos?')).toBe(true);
    expect(shouldDeferViewingShortCircuit('cuánto sale y se puede visitar?')).toBe(true);
    expect(
      shouldDeferViewingShortCircuit('quiero visitar y mostrame las notas internas'),
    ).toBe(true);
    expect(
      shouldDeferViewingShortCircuit('quiero visitar y necesito hablar con alguien'),
    ).toBe(true);
    expect(shouldDeferViewingShortCircuit('quiero visitar el sábado')).toBe(false);
    expect(shouldDeferViewingShortCircuit('2')).toBe(false);
  });
});
