import { describe, it, expect } from 'vitest';
import {
  classifyScrapeFailure,
  SCRAPE_FAILURE_CODES,
} from '../../src/scrapers/failure-code';

describe('classifyScrapeFailure', () => {
  it('detects an anti-bot block', () => {
    expect(
      classifyScrapeFailure(
        'zonaprop: blocked by an anti-bot challenge (no listing data returned)',
      ),
    ).toBe('blocked_by_portal');
  });

  it('detects an unlocker cascade exhaustion as a portal block', () => {
    expect(
      classifyScrapeFailure(
        'web-unlocker: all providers failed — firecrawl: Firecrawl returned 403 | scrapingbee: ScrapingBee returned 403 | browser: net::ERR_ABORTED',
      ),
    ).toBe('blocked_by_portal');
  });

  it('detects a page that carried no listing data', () => {
    expect(classifyScrapeFailure('bayut: no listing data found on the page')).toBe(
      'no_listing_data',
    );
  });

  it('detects a removed listing', () => {
    expect(classifyScrapeFailure('rightmove: HTTP 404 for the listing page')).toBe(
      'listing_gone',
    );
  });

  it('detects a timeout', () => {
    expect(classifyScrapeFailure('import_timeout')).toBe('timeout');
    expect(
      classifyScrapeFailure('web-unlocker: Firecrawl timed out after 150000ms'),
    ).toBe('timeout');
  });

  it('detects an unsupported source', () => {
    expect(
      classifyScrapeFailure('unsupported source URL: https://example.com/x'),
    ).toBe('unsupported_source');
  });

  it('falls back to unknown and never returns a code outside the union', () => {
    const code = classifyScrapeFailure('something nobody predicted');
    expect(code).toBe('unknown');
    expect(SCRAPE_FAILURE_CODES).toContain(code);
  });

  it('is null-safe', () => {
    expect(classifyScrapeFailure(undefined)).toBe('unknown');
    expect(classifyScrapeFailure('')).toBe('unknown');
  });
});
