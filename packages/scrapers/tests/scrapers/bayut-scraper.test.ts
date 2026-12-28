import { describe, it, expect } from 'vitest';
import { BayutScraper } from '../../src/scrapers/bayut-scraper';
import { usableListingOrThrow } from '../../src/scrapers/challenge';

const scraper = new BayutScraper();

const FIXTURE = `
<html><body>
  <h1 aria-label="Property header">Apartment in Downtown, Dubai</h1>
  <span aria-label="Price">AED 1,800,000</span>
  <span aria-label="Beds">2</span>
  <span aria-label="Baths">2</span>
  <span aria-label="Area">1,100 sqft</span>
  <img src="https://images.bayut.com/x.jpg" />
  <img src="https://images.bayut.com/y.jpg" />
  <img data-src="https://images.bayut.com/z.jpg" />
</body></html>
`;

describe('BayutScraper', () => {
  it('canHandle matches bayut URLs', () => {
    expect(scraper.canHandle('https://www.bayut.com/property/123')).toBe(true);
    expect(scraper.canHandle('https://bayut.com/property/123')).toBe(true);
    expect(scraper.canHandle('https://zonaprop.com.ar/123')).toBe(false);
  });

  it('parses listing fields', () => {
    const result = BayutScraper.parseHtml(FIXTURE);
    expect(result.source).toBe('bayut');
    expect(result.address).toMatch(/Downtown/);
    expect(result.beds).toBe(2);
    expect(result.baths).toBe(2);
    expect(result.photos.length).toBeGreaterThanOrEqual(2);
  });

  it('extracts price', () => {
    const result = BayutScraper.parseHtml(FIXTURE);
    expect(result.currency).toBe('AED');
    expect(result.priceCents).toBe(180000000);
  });

  it('converts the default sqft area to m²', () => {
    const result = BayutScraper.parseHtml(FIXTURE);
    // Bayut's default unit is sqft; 1,100 sqft / 10.7639104 ≈ 102 m².
    expect(result.m2).toBe(102.19);
  });

  it('keeps an explicit sqm area as-is', () => {
    const sqm = FIXTURE.replace('1,100 sqft', '102 sqm');
    expect(BayutScraper.parseHtml(sqm).m2).toBe(102);
  });

  it('derives operationType from the header (rent / sale)', () => {
    const rent = FIXTURE.replace(
      'Apartment in Downtown, Dubai',
      'Apartment for Rent in Downtown, Dubai',
    );
    expect(BayutScraper.parseHtml(rent).operationType).toBe('rent');
    const sale = FIXTURE.replace(
      'Apartment in Downtown, Dubai',
      'Apartment for Sale in Downtown, Dubai',
    );
    expect(BayutScraper.parseHtml(sale).operationType).toBe('sale');
    expect(BayutScraper.parseHtml(FIXTURE).operationType).toBeUndefined();
  });

  it('throws on an anti-bot challenge / dataless page (no empty success)', () => {
    const challenge =
      '<html><body><div id="challenge-running"></div></body></html>';
    expect(() =>
      usableListingOrThrow(challenge, BayutScraper.parseHtml, 'bayut'),
    ).toThrow(/bayut/);
    // A dataless page (no challenge marker) also throws rather than returning empty.
    expect(() =>
      usableListingOrThrow('<html><body></body></html>', BayutScraper.parseHtml, 'bayut'),
    ).toThrow(/bayut/);
    // The real fixture still passes the guard.
    const ok = usableListingOrThrow(FIXTURE, BayutScraper.parseHtml, 'bayut');
    expect(ok.address).toMatch(/Downtown/);
  });

  it('handles missing fields gracefully', () => {
    const result = BayutScraper.parseHtml('<html><body></body></html>');
    expect(result.source).toBe('bayut');
    expect(result.address).toBe('Unknown address');
    expect(result.photos).toEqual([]);
  });
});

describe('BayutScraper.canHandle host anchoring', () => {
  const s = new BayutScraper();
  it('accepts real bayut hosts', () => {
    expect(s.canHandle('https://www.bayut.com/property/details-1.html')).toBe(true);
    expect(s.canHandle('https://bayut.sa/x')).toBe(true);
    expect(s.canHandle('https://www.bayut.com.eg/x')).toBe(true);
  });
  it('rejects lookalike hosts', () => {
    expect(s.canHandle('https://bayut.evil.com/x')).toBe(false);
    expect(s.canHandle('https://bayut.attacker.net/x')).toBe(false);
    expect(s.canHandle('https://x.bayut.io.evil.com/x')).toBe(false);
  });
});

describe('BayutScraper decimal price', () => {
  it('keeps the fractional part', () => {
    const l = BayutScraper.parseHtml(
      `<span aria-label="Price">AED 1,250.50</span>`,
    );
    expect(l.currency).toBe('AED');
    expect(l.priceCents).toBe(125_050);
  });
});
