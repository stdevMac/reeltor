import { describe, expect, it } from 'vitest';
import { supportsMortgageEstimate } from './mortgage-calculator';

describe('supportsMortgageEstimate', () => {
  it('allows hard-currency markets where US-style defaults are plausible', () => {
    expect(supportsMortgageEstimate('USD')).toBe(true);
    expect(supportsMortgageEstimate('usd')).toBe(true);
    expect(supportsMortgageEstimate('AED')).toBe(true);
    expect(supportsMortgageEstimate('EUR')).toBe(true);
    expect(supportsMortgageEstimate('GBP')).toBe(true);
  });

  it('hides the calculator for LATAM soft currencies (misleading defaults)', () => {
    expect(supportsMortgageEstimate('ARS')).toBe(false);
    expect(supportsMortgageEstimate('BRL')).toBe(false);
    expect(supportsMortgageEstimate('MXN')).toBe(false);
    expect(supportsMortgageEstimate(null)).toBe(false);
    expect(supportsMortgageEstimate(undefined)).toBe(false);
  });
});
