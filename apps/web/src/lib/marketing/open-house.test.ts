import { describe, expect, it } from 'vitest';
import { formatOpenHouseWhen } from './open-house';

describe('formatOpenHouseWhen', () => {
  it('turns the stored datetime-local value into readable copy per language', () => {
    const raw = '2026-10-01T18:00';
    expect(formatOpenHouseWhen(raw, 'en-US')).toMatch(/^Thu, Oct 1, 6:00\sPM$/);
    expect(formatOpenHouseWhen(raw, 'es-AR')).toMatch(/^Jue.*1.*oct/i);
    expect(formatOpenHouseWhen(raw, 'pt-BR')).toMatch(/^Qui.*1.*out.*18:00/i);
  });

  it('leaves free text and missing values alone', () => {
    expect(formatOpenHouseWhen('Saturday 3pm', 'en')).toBe('Saturday 3pm');
    expect(formatOpenHouseWhen(undefined, 'en')).toBeUndefined();
  });
});
