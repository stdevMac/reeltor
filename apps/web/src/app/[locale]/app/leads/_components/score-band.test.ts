import { describe, it, expect } from 'vitest';
import { scoreBand } from './score-band';

describe('scoreBand', () => {
  it('>= 60 strong', () => {
    expect(scoreBand(60)).toBe('strong');
    expect(scoreBand(95)).toBe('strong');
  });
  it('30..59 fair', () => {
    expect(scoreBand(30)).toBe('fair');
    expect(scoreBand(59)).toBe('fair');
  });
  it('< 30 weak', () => {
    expect(scoreBand(0)).toBe('weak');
    expect(scoreBand(29)).toBe('weak');
  });
});
