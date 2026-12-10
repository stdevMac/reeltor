import { describe, expect, it } from 'vitest';
import { initials } from './initials';

describe('initials', () => {
  it('takes the first two letters of a single-word name', () => {
    expect(initials('Marcos')).toBe('MA');
  });

  it('takes first + last initials of a multi-word name', () => {
    expect(initials('Maria Morales')).toBe('MM');
    expect(initials('Ana Paula Suárez')).toBe('AS');
  });

  it('strips non-letter characters before taking initials', () => {
    expect(initials('  marcos  ')).toBe('MA');
    expect(initials("O'Brien")).toBe('OB'); // apostrophe stripped → "OBrien"
  });

  it('falls back to a middot for empty / letterless input', () => {
    expect(initials('')).toBe('·');
    expect(initials('   ')).toBe('·');
    expect(initials('123 !!!')).toBe('·');
  });

  it('uppercases unicode letters', () => {
    expect(initials('ámbar')).toBe('ÁM');
  });
});
