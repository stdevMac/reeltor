import { describe, expect, it } from 'vitest';
import {
  buildDisambiguation,
  DISAMBIGUATION_PAGE_SIZE,
  isNoneOfTheseReply,
} from '../src/disambiguate';

const roster = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ label: `Barrio ${i + 1}` }));

describe('buildDisambiguation', () => {
  it('numbers every listing when the roster fits on one page', () => {
    const text = buildDisambiguation({ listings: roster(3), locale: 'es' });
    expect(text).toContain('1. Barrio 1');
    expect(text).toContain('3. Barrio 3');
  });

  it('renders at most DISAMBIGUATION_PAGE_SIZE entries and adds a narrowing hint', () => {
    const text = buildDisambiguation({ listings: roster(20), locale: 'es' });
    expect(text).toContain(`${DISAMBIGUATION_PAGE_SIZE}. Barrio ${DISAMBIGUATION_PAGE_SIZE}`);
    expect(text).not.toContain(`${DISAMBIGUATION_PAGE_SIZE + 1}. Barrio`);
    // The narrowing hint tells the buyer they can name a neighborhood instead.
    expect(text.split('\n').length).toBeLessThanOrEqual(DISAMBIGUATION_PAGE_SIZE + 4);
  });

  it('always offers a none-of-these escape hatch', () => {
    for (const locale of ['es', 'pt', 'en'] as const) {
      const text = buildDisambiguation({ listings: roster(3), locale });
      expect(text.trim().length).toBeGreaterThan(0);
      // The last option must be selectable by the detector below.
      const lastLine = text.trim().split('\n').slice(-2)[0]!;
      expect(isNoneOfTheseReply(lastLine.replace(/^\d+\.\s*/, ''))).toBe(true);
    }
  });
});

describe('isNoneOfTheseReply', () => {
  it('matches explicit none-of-these phrasings in es/pt/en', () => {
    expect(isNoneOfTheseReply('ninguna de estas')).toBe(true);
    expect(isNoneOfTheseReply('Ninguna')).toBe(true);
    expect(isNoneOfTheseReply('nenhuma dessas')).toBe(true);
    expect(isNoneOfTheseReply('none of these')).toBe(true);
    expect(isNoneOfTheseReply('otra')).toBe(true);
  });

  it('does not fire on a normal selection or a fact question', () => {
    expect(isNoneOfTheseReply('2')).toBe(false);
    expect(isNoneOfTheseReply('Palermo')).toBe(false);
    expect(isNoneOfTheseReply('cuanto sale?')).toBe(false);
  });
});
