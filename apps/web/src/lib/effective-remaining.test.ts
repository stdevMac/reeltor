import { describe, expect, it } from 'vitest';
import { effectiveRemaining } from './effective-remaining';

describe('effectiveRemaining', () => {
  it('returns the pool balance untouched for an uncapped kind (cap null)', () => {
    expect(effectiveRemaining(120, null, 40)).toBe(120);
    expect(effectiveRemaining(0, null, 999)).toBe(0);
  });

  it('returns min(pool, cap - mtd) for a capped kind', () => {
    // cap headroom (10 - 4 = 6) is the binding limit, below the pool of 120.
    expect(effectiveRemaining(120, 10, 4)).toBe(6);
  });

  it('returns the pool when the cap headroom exceeds the pool', () => {
    // cap headroom (500 - 3 = 497) is larger than the pool, so the pool binds.
    expect(effectiveRemaining(40, 500, 3)).toBe(40);
  });

  it('clamps at 0 when the member has spent their whole cap', () => {
    expect(effectiveRemaining(120, 10, 10)).toBe(0);
  });

  it('clamps at 0 when month-to-date spend exceeds the cap (never negative)', () => {
    expect(effectiveRemaining(120, 10, 25)).toBe(0);
  });

  it('never exceeds the pool even with a generous cap and no spend', () => {
    expect(effectiveRemaining(7, 1000, 0)).toBe(7);
  });
});
