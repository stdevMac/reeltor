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
    ]) {
      expect(detectVideoIntent(t)).toBe(true);
    }
  });
  it('does NOT match ordinary text (no false positives)', () => {
    for (const t of ['cuánto sale?', 'tiene cochera?', 'is it available?', 'aceptan mascotas?']) {
      expect(detectVideoIntent(t)).toBe(false);
    }
  });
});
