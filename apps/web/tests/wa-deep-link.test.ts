import { describe, expect, it } from 'vitest';
import { buildWaUrl } from '../src/lib/wa-deep-link';

describe('buildWaUrl phone normalisation', () => {
  it('strips a leading + from an E.164 number', () => {
    const url = buildWaUrl({ phoneE164: '+5491145558821', message: 'hi' });
    expect(url).toBe('https://wa.me/5491145558821?text=hi');
  });

  it('strips spaces from a human-typed number', () => {
    const url = buildWaUrl({ phoneE164: '+54 911 4555 8821', message: 'hi' });
    expect(url).toBe('https://wa.me/5491145558821?text=hi');
  });

  it('strips dashes and parentheses', () => {
    const url = buildWaUrl({
      phoneE164: '+1 (212) 555-0178',
      message: 'hi',
    });
    expect(url).toBe('https://wa.me/12125550178?text=hi');
  });

  it('accepts a bare digits string (no plus)', () => {
    const url = buildWaUrl({ phoneE164: '12125550178', message: 'hi' });
    expect(url).toBe('https://wa.me/12125550178?text=hi');
  });
});

describe('buildWaUrl edge cases', () => {
  it('throws when phone is empty after normalisation', () => {
    expect(() => buildWaUrl({ phoneE164: '', message: 'hi' })).toThrow();
    expect(() => buildWaUrl({ phoneE164: '   ', message: 'hi' })).toThrow();
    expect(() => buildWaUrl({ phoneE164: '+--()  ', message: 'hi' })).toThrow();
  });
});

describe('buildWaUrl message encoding', () => {
  it('URI-encodes spaces, newlines, and unicode', () => {
    const url = buildWaUrl({
      phoneE164: '+5491145558821',
      message: 'Hola María — sobre la propiedad\n¿hablamos?',
    });
    // %20 spaces, %0A newline, %C3%ADa for accented chars
    expect(url).toContain('Hola%20Mar%C3%ADa');
    expect(url).toContain('%0A');
    // Bare ?, &, = inside the message must be percent-encoded so they don't
    // break the wa.me query string.
    const tricky = buildWaUrl({
      phoneE164: '+5491145558821',
      message: 'a=b&c=d?',
    });
    expect(tricky).toBe(
      'https://wa.me/5491145558821?text=a%3Db%26c%3Dd%3F',
    );
  });
});
