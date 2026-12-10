import { describe, it, expect } from 'vitest';
import { extractLdJsonGeo } from '../../src/scrapers/ld-json-geo';

function ldScript(obj: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
}

describe('extractLdJsonGeo', () => {
  it('reads a GeoCoordinates geo block off a realty node', () => {
    const html = ldScript({
      '@type': 'Apartment',
      name: 'Lovely flat',
      geo: { '@type': 'GeoCoordinates', latitude: -34.5879, longitude: -58.4192 },
    });
    expect(extractLdJsonGeo(html)).toEqual({ lat: -34.5879, lng: -58.4192 });
  });

  it('parses string-typed coordinates', () => {
    const html = ldScript({
      '@type': 'House',
      geo: { latitude: '25.1972', longitude: '55.2744' },
    });
    expect(extractLdJsonGeo(html)).toEqual({ lat: 25.1972, lng: 55.2744 });
  });

  it('finds coordinates nested in an @graph array', () => {
    const html = ldScript({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage' },
        { '@type': 'Residence', geo: { latitude: 40.7128, longitude: -74.006 } },
      ],
    });
    expect(extractLdJsonGeo(html)).toEqual({ lat: 40.7128, lng: -74.006 });
  });

  it('scans multiple ld+json blocks and returns the first valid pin', () => {
    const html =
      ldScript({ '@type': 'BreadcrumbList' }) +
      ldScript({ '@type': 'Apartment', geo: { latitude: -23.5505, longitude: -46.6333 } });
    expect(extractLdJsonGeo(html)).toEqual({ lat: -23.5505, lng: -46.6333 });
  });

  it('rejects the (0,0) null-island placeholder', () => {
    const html = ldScript({ '@type': 'Apartment', geo: { latitude: 0, longitude: 0 } });
    expect(extractLdJsonGeo(html)).toBeUndefined();
  });

  it('rejects out-of-range coordinates', () => {
    const html = ldScript({ geo: { latitude: 999, longitude: 10 } });
    expect(extractLdJsonGeo(html)).toBeUndefined();
  });

  it('returns undefined when there is no geo block', () => {
    const html = ldScript({ '@type': 'Apartment', name: 'No coords here' });
    expect(extractLdJsonGeo(html)).toBeUndefined();
  });

  it('ignores malformed ld+json without throwing', () => {
    const html = '<script type="application/ld+json">{ not json </script>';
    expect(extractLdJsonGeo(html)).toBeUndefined();
  });

  it('returns undefined for a page with no ld+json at all', () => {
    expect(extractLdJsonGeo('<html><body>nothing</body></html>')).toBeUndefined();
  });
});
