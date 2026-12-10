import { describe, it, expect } from 'vitest';
import { ScraperRegistry } from '../../src/scrapers/registry';
import { ZonapropScraper } from '../../src/scrapers/zonaprop-scraper';
import { BayutScraper } from '../../src/scrapers/bayut-scraper';

/**
 * H3a — exact registrable-domain allowlist.
 *
 * The prior regexes claimed end-anchoring was enough but still matched
 * lookalikes like `zonaprop.evil.com` and `bayut.xyz`. Every canHandle must
 * accept only known registrable domains (host === d || host.endsWith('.'+d)).
 */
describe('scraper host allowlist (exact registrable domains)', () => {
  it('rejects zonaprop lookalikes that previously matched the open-TLD regex', () => {
    const z = new ZonapropScraper();
    expect(z.canHandle('https://zonaprop.evil.com/propiedades/1.html')).toBe(false);
    expect(z.canHandle('https://x.zonaprop.attacker.io/x')).toBe(false);
    expect(ScraperRegistry.resolve('https://zonaprop.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://x.zonaprop.attacker.io/x')).toBeNull();
  });

  it('rejects bayut lookalikes that previously matched the open-TLD regex', () => {
    const b = new BayutScraper();
    expect(b.canHandle('https://bayut.xyz/property/1')).toBe(false);
    expect(b.canHandle('https://bayut.abc.io/property/1')).toBe(false);
    expect(ScraperRegistry.resolve('https://bayut.xyz/property/1')).toBeNull();
    expect(ScraperRegistry.resolve('https://bayut.abc.io/property/1')).toBeNull();
  });

  it('still accepts real portal hosts (incl. www + multi-segment TLDs)', () => {
    expect(new ZonapropScraper().canHandle('https://www.zonaprop.com.ar/p/1.html')).toBe(true);
    expect(new BayutScraper().canHandle('https://www.bayut.com/property/1')).toBe(true);
    expect(new BayutScraper().canHandle('https://bayut.sa/x')).toBe(true);
    expect(new BayutScraper().canHandle('https://www.bayut.com.eg/x')).toBe(true);
    expect(ScraperRegistry.resolve('https://www.properati.com.co/detalle/1')?.source).toBe(
      'properati',
    );
    expect(ScraperRegistry.resolve('https://www.inmuebles24.com.mx/123')?.source).toBe(
      'inmuebles24',
    );
  });
});
