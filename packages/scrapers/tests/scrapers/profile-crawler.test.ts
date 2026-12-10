import { describe, it, expect } from 'vitest';
import { ScraperRegistry } from '../../src/scrapers/registry';
import {
  PROFILE_CRAWLERS,
  normalizeListingUrl,
} from '../../src/scrapers/profile-crawler';

const BAYUT_PROFILE = 'https://www.bayut.com/brokers/acme-real-estate-1234/';
const BAYUT_HTML = `
<nav><a href="/for-sale/property/dubai/">Buy</a><a href="/brokers/">All brokers</a></nav>
<a href="/property/details-9000001.html">Unit A</a>
<a href="https://www.bayut.com/property/details-9000002.html#gallery">Unit B</a>
<a href="/property/details-9000001.html">Unit A again</a>
<a href="https://www.propertyfinder.ae/en/property/1.html">Other portal</a>
<a href="mailto:sales@acme.ae">Mail us</a>
`;

describe('ScraperRegistry.resolveProfile', () => {
  it('resolves a supported portal profile page', () => {
    expect(ScraperRegistry.resolveProfile(BAYUT_PROFILE)?.source).toBe('bayut');
  });

  it('returns null for a portal we do not read yet', () => {
    expect(
      ScraperRegistry.resolveProfile('https://www.olx.com.br/imoveis/agencia/x'),
    ).toBeNull();
  });

  it('returns null for a listing detail page on a supported portal', () => {
    expect(
      ScraperRegistry.resolveProfile(
        'https://www.bayut.com/property/details-9000001.html',
      ),
    ).toBeNull();
  });

  it('rejects a profile path on a non-portal host (H3d host gate)', () => {
    // Path-only canHandle used to accept evil.com/inmobiliarias/… as zonaprop.
    expect(
      ScraperRegistry.resolveProfile('https://evil.example/inmobiliarias/acme'),
    ).toBeNull();
    expect(
      ScraperRegistry.resolveProfile('https://attacker.io/brokers/acme-real-estate'),
    ).toBeNull();
  });

  it('covers more than one market so bulk import is not single-market', () => {
    expect(new Set(PROFILE_CRAWLERS.map((c) => c.source)).size)
      .toBeGreaterThanOrEqual(4);
  });

  it('never names a crawler the inbound registry cannot scrape', () => {
    const sources = new Set(ScraperRegistry.supportedSources());
    for (const c of PROFILE_CRAWLERS) expect(sources.has(c.source)).toBe(true);
  });
});

describe('ScraperRegistry.profileListingUrls', () => {
  const crawler = ScraperRegistry.resolveProfile(BAYUT_PROFILE)!;

  it('keeps only same-portal listing detail URLs, deduped and normalized', () => {
    expect(
      ScraperRegistry.profileListingUrls(crawler, BAYUT_HTML, BAYUT_PROFILE),
    ).toEqual([
      'https://www.bayut.com/property/details-9000001.html',
      'https://www.bayut.com/property/details-9000002.html',
    ]);
  });

  it('honours the per-crawler ceiling', () => {
    const many = Array.from(
      { length: 400 },
      (_, i) => `<a href="/property/details-${1000 + i}.html">x</a>`,
    ).join('');
    expect(
      ScraperRegistry.profileListingUrls(crawler, many, BAYUT_PROFILE).length,
    ).toBe(crawler.maxUrls);
  });

  it('returns an empty list when the page carried no listings', () => {
    expect(
      ScraperRegistry.profileListingUrls(crawler, '<p>blocked</p>', BAYUT_PROFILE),
    ).toEqual([]);
  });
});

describe('normalizeListingUrl', () => {
  it('drops the hash and the trailing slash and lowercases the host', () => {
    expect(normalizeListingUrl('https://WWW.Bayut.com/property/x/#a')).toBe(
      'https://www.bayut.com/property/x',
    );
  });
});
