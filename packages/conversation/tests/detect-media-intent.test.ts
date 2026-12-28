import { describe, expect, it } from 'vitest';
import { detectVideoIntent } from '../src/detect-media-intent';

describe('detectVideoIntent', () => {
  it('matches video/tour phrasings across es/en/pt', () => {
    for (const t of [
      'me mandás el video?',
      'do you have a tour?',
      'tem um vídeo do imóvel?',
      'hay un recorrido?',
      'mandame la filmación',
      'me pasás un clip?',
      'is there a virtual tour?',
      '¿tienen recorrido virtual?',
    ]) {
      expect(detectVideoIntent(t)).toBe(true);
    }
  });
  it('leaves a tour of the place to the visits', () => {
    for (const t of [
      'Can I schedule a tour for tomorrow?',
      'do you have time for a tour on Friday?',
      '¿se puede hacer un recorrido mañana?',
      'quero agendar um tour',
      'Can I have a tour?',
      'When can I have a tour of the house?',
      'Could we have a tour on Friday?',
      'Do you have any tours this Saturday?',
      '¿Tienen recorridos el sábado?',
      'Vocês têm tour no sábado?',
    ]) {
      expect(detectVideoIntent(t), t).toBe(false);
    }
  });
  it('does NOT match ordinary text (no false positives)', () => {
    for (const t of ['cuánto sale?', 'tiene cochera?', 'is it available?', 'aceptan mascotas?']) {
      expect(detectVideoIntent(t)).toBe(false);
    }
  });
});
