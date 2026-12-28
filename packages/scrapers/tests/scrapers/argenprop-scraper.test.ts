import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { ArgenpropScraper } from '../../src/scrapers/argenprop-scraper';

const html = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'argenprop.html'),
  'utf8',
);

describe('ArgenpropScraper.parseHtml (synthetic fixture)', () => {
  const l = ArgenpropScraper.parseHtml(html);

  it('source + address', () => {
    expect(l.source).toBe('argenprop');
    expect(l.address).toMatch(/123 Maple St/i);
  });

  it('neighborhood Barrio Demo', () => {
    expect(l.neighborhood).toMatch(/Barrio Demo/i);
  });

  it('price 648000 ARS / 64800000 cents', () => {
    expect(l.priceCents).toBe(64800000);
    expect(l.currency).toBe('ARS');
  });

  it('expensas 125000 ARS as a fee', () => {
    const fee = l.fees?.find((f) => /expensas/i.test(f.key));
    expect(fee?.amountCents).toBe(12500000);
    expect(fee?.currency).toBe('ARS');
  });

  it('beds 1 / baths 1 / 2 ambientes', () => {
    expect(l.beds).toBe(1);
    expect(l.baths).toBe(1);
    expect(l.disposition).toMatch(/2/);
  });

  it('area 40 m2', () => {
    expect(l.m2).toBe(40);
  });

  it('photos are real gallery URLs under /static-content/ (no logo/UI assets)', () => {
    expect(l.photos.length).toBeGreaterThan(0);
    for (const u of l.photos) {
      expect(/argenprop\.com/i.test(u)).toBe(true);
      // Real listing photos live under /static-content/; UI assets do not.
      expect(/\/static-content\//i.test(u)).toBe(true);
    }
    // The Argenprop site logo (pulled in via og:image / preload) must never
    // leak into the listing gallery.
    expect(l.photos.some((u) => /argenprop-logo/i.test(u))).toBe(false);
  });
});

describe('ArgenpropScraper expensas currency (E3)', () => {
  it('keeps expensas in ARS even when the listing price is USD', () => {
    const usdHtml = `
      <p class="titlebar__price">U$S 200.000</p>
      <p class="titlebar__expenses">Expensas $ 125.000</p>
    `;
    const l = ArgenpropScraper.parseHtml(usdHtml);
    expect(l.currency).toBe('USD'); // the sale price is USD …
    const fee = l.fees?.find((f) => /expensas/i.test(f.key));
    expect(fee?.amountCents).toBe(12500000);
    expect(fee?.currency).toBe('ARS'); // … but expensas are always ARS.
  });
});

describe('ArgenpropScraper decimal area (E3)', () => {
  it('parses a fractional m² value ("40,5 m²" → 40.5)', () => {
    const html = `
      <h3>Sup. total: <strong>40,5 m²</strong></h3>
    `;
    const l = ArgenpropScraper.parseHtml(html);
    expect(l.m2).toBe(40.5);
  });

  it('still parses an integer m² value', () => {
    const html = `<h3>Sup. total: <strong>55 m²</strong></h3>`;
    expect(ArgenpropScraper.parseHtml(html).m2).toBe(55);
  });
});

describe('ArgenpropScraper', () => {
  it('canHandle matches argenprop URLs', () => {
    const scraper = new ArgenpropScraper();
    expect(scraper.canHandle('https://www.argenprop.com/departamento/123')).toBe(true);
    expect(scraper.canHandle('https://zonaprop.com.ar/123')).toBe(false);
  });
});
