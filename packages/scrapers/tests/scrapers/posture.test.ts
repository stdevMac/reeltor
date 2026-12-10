import { describe, it, expect } from 'vitest';
import { SCRAPER_POSTURE, postureFor } from '../../src/scrapers/posture';
import { ScraperRegistry } from '../../src/scrapers/registry';

describe('SCRAPER_POSTURE', () => {
  it('documents every source in the registry and nothing else', () => {
    expect(Object.keys(SCRAPER_POSTURE).sort()).toEqual(
      [...ScraperRegistry.supportedSources()].sort(),
    );
  });

  it('gives every source a non-empty defence and country', () => {
    for (const [source, posture] of Object.entries(SCRAPER_POSTURE)) {
      expect(posture.country, source).toMatch(/^[A-Z]{2}$/);
      expect(posture.defence.length, source).toBeGreaterThan(0);
      expect(posture.languages.length, source).toBeGreaterThan(0);
    }
  });

  it('returns a conservative default for an unknown source', () => {
    expect(postureFor('nonexistent').reliability).toBe('unknown');
  });
});
