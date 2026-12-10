import { describe, expect, it } from 'vitest';
import {
  demoHubShareUrl,
  demoListingCanonicalUrl,
  demoListingShareUrl,
} from './demo-catalogue-media';
import { buildLocaleAlternates } from './public-url';

describe('demo public share URLs (must not use /u for isDemo listings)', () => {
  const host = 'example.com';

  it('demo listing WA/JSON-LD URLs point at /demo, not /u/reeltor-demo', () => {
    const share = demoListingShareUrl(host, 'en', 'demo-palermo-soho-loft');
    const absolute = demoListingCanonicalUrl(host, 'demo-palermo-soho-loft');
    expect(share).toBe(
      'https://example.com/en/demo/demo-palermo-soho-loft',
    );
    expect(absolute).toBe(
      'https://example.com/demo/demo-palermo-soho-loft',
    );
    expect(share).not.toContain('/u/');
    expect(absolute).not.toContain('/u/');
  });

  it('demo profile WA URL points at /demo hub', () => {
    expect(demoHubShareUrl(host)).toBe('https://example.com/demo');
  });

  it('demo listing metadata alternates self-reference /demo/{slug}, not homepage', () => {
    const slug = 'demo-palermo-soho-loft';
    const alternates = buildLocaleAlternates('en', `/demo/${slug}`);
    expect(alternates.canonical).toMatch(new RegExp(`/en/demo/${slug}$`));
    expect(alternates.canonical).not.toMatch(/\/en\/?$/);
    expect(alternates.languages.en).toContain(`/en/demo/${slug}`);
    expect(alternates.languages['es-AR']).toContain(`/es-AR/demo/${slug}`);
  });
});
