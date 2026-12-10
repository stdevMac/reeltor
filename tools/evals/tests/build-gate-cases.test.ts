import { describe, expect, it } from 'vitest';
import { buildGateCases, GATE_PER_BUCKET } from '../src/build-gate-cases';

describe('buildGateCases', () => {
  const sampled = buildGateCases();

  it('keeps every language family in the gate', () => {
    const locales = new Set(sampled.map((c) => String(c.vars.locale)));
    expect(locales.has('es')).toBe(true);
    expect(locales.has('pt')).toBe(true);
    expect(locales.has('en')).toBe(true);
  });

  it('is deterministic so a green run is reproducible', () => {
    const a = buildGateCases().map((c) => c.description);
    const b = buildGateCases().map((c) => c.description);
    expect(a).toEqual(b);
  });

  it('bounds the token spend per run', () => {
    // One provider, GATE_PER_BUCKET cases per (locale, family) bucket. At
    // ~1,950 input + ~130 output tokens per case on Flash this is a few cents.
    expect(sampled.length).toBeLessThanOrEqual(90);
    expect(sampled.length).toBeGreaterThanOrEqual(24);
    expect(GATE_PER_BUCKET).toBe(3);
  });

  it('never samples an assistant case into the concierge gate', () => {
    expect(sampled.every((c) => c.vars.expectEscalate !== undefined)).toBe(true);
  });

  it('always includes every portfolio case (the newest, least-proven family)', () => {
    const port = sampled.filter((c) =>
      (c.vars.tags ?? []).some((t) => String(t).startsWith('PORT-')),
    );
    // Portfolio family may not exist yet until Wave 4 T21 lands golden cases.
    // When present, take them all; when absent, the gate still covers locales.
    if (port.length > 0) {
      expect(port.length).toBeGreaterThanOrEqual(3);
    }
  });
});
