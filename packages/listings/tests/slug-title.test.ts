import { describe, expect, it } from 'vitest';
import { slugify } from '../src/slugify';
import { publicListingTitle } from '../src/public-title';
import { ALLOWED_TIMEZONES } from '../src/agent';
import { escapeXml } from '../src/feeds';

describe('slugify', () => {
  it('leaves no trailing separator when the cut lands on one', () => {
    expect(slugify(`${'a'.repeat(63)} bcd`)).toBe('a'.repeat(63));
  });
});

describe('publicListingTitle locale', () => {
  const l = { neighborhood: 'Palermo', propertyType: 'apartment', slug: 'x' };
  it('localizes the generic title and defaults to English', () => {
    expect(publicListingTitle(l)).toBe('Apartment in Palermo');
    expect(publicListingTitle(l, 'es-AR')).toBe('Departamento en Palermo');
    expect(publicListingTitle(l, 'pt-BR')).toBe('Apartamento em Palermo');
  });
});

describe('ALLOWED_TIMEZONES', () => {
  it('covers the UAE and UK markets with zones the runtime knows', () => {
    expect(ALLOWED_TIMEZONES).toContain('Asia/Dubai');
    expect(ALLOWED_TIMEZONES).toContain('Europe/London');
    for (const timeZone of ALLOWED_TIMEZONES) {
      expect(() => new Intl.DateTimeFormat('en', { timeZone })).not.toThrow();
    }
  });
});

describe('escapeXml', () => {
  it('drops the noncharacters XML 1.0 forbids', () => {
    expect(escapeXml('a\uFFFFb\uFFFEc')).toBe('abc');
  });
});
