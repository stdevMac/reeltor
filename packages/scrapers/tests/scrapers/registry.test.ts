import { describe, it, expect } from 'vitest';
import { ScraperRegistry } from '../../src/scrapers/registry';

describe('ScraperRegistry', () => {
  it('resolves zonaprop URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.zonaprop.com.ar/propiedades/123.html');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('zonaprop');
  });

  it('resolves bayut URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.bayut.com/property/123');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('bayut');
  });

  it('resolves argenprop URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.argenprop.com/departamento/123');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('argenprop');
  });

  it('returns null for mercadolibre URLs (removed — login-walled)', () => {
    expect(ScraperRegistry.resolve('https://inmuebles.mercadolibre.com.ar/MLA-123')).toBeNull();
  });

  it('resolves properati URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.properati.com.ar/detalle/123');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('properati');
  });

  it('resolves propertyfinder URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.propertyfinder.ae/property/123');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('propertyfinder');
  });

  it('resolves dubizzle URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.dubizzle.com/en/property/123');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('dubizzle');
  });

  it('resolves idealista URLs', () => {
    const scraper = ScraperRegistry.resolve('https://www.idealista.com/inmueble/123/');
    expect(scraper).not.toBeNull();
    expect(scraper!.source).toBe('idealista');
  });

  it('returns null for unsupported URLs', () => {
    expect(ScraperRegistry.resolve('https://www.google.com')).toBeNull();
  });

  it('returns null for invalid URLs', () => {
    expect(ScraperRegistry.resolve('not-a-url')).toBeNull();
  });

  it('rejects spoofed host suffixes (end-anchored canHandle)', () => {
    expect(ScraperRegistry.resolve('https://argenprop.com.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://bayut.com.attacker.net/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://zonaprop.com.ar.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://rightmove.co.uk.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://idealista.com.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://dubizzle.com.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://propertyfinder.ae.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://inmuebles24.com.evil.com/x')).toBeNull();
    expect(ScraperRegistry.resolve('https://properati.com.ar.evil.com/x')).toBeNull();
  });

  it('still resolves the real (incl. multi-segment TLD) hosts', () => {
    expect(ScraperRegistry.resolve('https://www.inmuebles24.com.mx/123')?.source).toBe('inmuebles24');
    expect(ScraperRegistry.resolve('https://www.bayut.com/property/1')?.source).toBe('bayut');
    expect(ScraperRegistry.resolve('https://www.zonaprop.com.ar/p/1.html')?.source).toBe('zonaprop');
    // Properati is multi-country: base .com plus per-country TLDs all resolve.
    expect(ScraperRegistry.resolve('https://www.properati.com/detalle/1')?.source).toBe('properati');
    expect(ScraperRegistry.resolve('https://www.properati.com.co/detalle/1')?.source).toBe('properati');
  });

  it('lists all supported sources', () => {
    const sources = ScraperRegistry.supportedSources();
    expect(sources).toContain('zonaprop');
    expect(sources).toContain('bayut');
    expect(sources).toContain('argenprop');
    expect(sources).toContain('properati');
    expect(sources).toContain('propertyfinder');
    expect(sources).toContain('dubizzle');
    expect(sources).toContain('idealista');
    expect(sources).toContain('inmuebles24');
    expect(sources).toContain('rightmove');
    expect(sources).not.toContain('mercadolibre');
  });
});
