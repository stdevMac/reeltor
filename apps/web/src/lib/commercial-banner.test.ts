import { describe, expect, it } from 'vitest';
import { resolveCommercialBannerUrl } from './commercial-banner';

describe('resolveCommercialBannerUrl', () => {
  it('returns null when unset, blank, invalid, or non-http(s)', () => {
    expect(resolveCommercialBannerUrl(undefined, 'en')).toBeNull();
    expect(resolveCommercialBannerUrl(null, 'es-AR')).toBeNull();
    expect(resolveCommercialBannerUrl('', 'pt-BR')).toBeNull();
    expect(resolveCommercialBannerUrl('   ', 'en')).toBeNull();
    expect(resolveCommercialBannerUrl('not-a-url', 'en')).toBeNull();
    expect(resolveCommercialBannerUrl('javascript:alert(1)', 'en')).toBeNull();
    expect(resolveCommercialBannerUrl('data:text/html,hi', 'en')).toBeNull();
    expect(resolveCommercialBannerUrl('ftp://hosting.example.com/deploy', 'en')).toBeNull();
  });

  it('localizes a base path cleanly without trailing slash', () => {
    const base = 'https://hosting.example.com/deploy';
    expect(resolveCommercialBannerUrl(base, 'en')).toBe(
      'https://hosting.example.com/deploy/',
    );
    expect(resolveCommercialBannerUrl(base, 'es-AR')).toBe(
      'https://hosting.example.com/es/deploy/',
    );
    expect(resolveCommercialBannerUrl(base, 'pt-BR')).toBe(
      'https://hosting.example.com/pt/deploy/',
    );
  });

  it('handles trailing slashes cleanly without doubling slashes', () => {
    const base = 'https://hosting.example.com/deploy/';
    expect(resolveCommercialBannerUrl(base, 'en')).toBe(
      'https://hosting.example.com/deploy/',
    );
    expect(resolveCommercialBannerUrl(base, 'es-AR')).toBe(
      'https://hosting.example.com/es/deploy/',
    );
    expect(resolveCommercialBannerUrl(base, 'pt-BR')).toBe(
      'https://hosting.example.com/pt/deploy/',
    );
  });

  it('handles root domain URLs with and without trailing slash', () => {
    for (const base of ['https://hosting.example.com', 'https://hosting.example.com/']) {
      expect(resolveCommercialBannerUrl(base, 'en')).toBe(
        'https://hosting.example.com/',
      );
      expect(resolveCommercialBannerUrl(base, 'es-AR')).toBe(
        'https://hosting.example.com/es/',
      );
      expect(resolveCommercialBannerUrl(base, 'pt-BR')).toBe(
        'https://hosting.example.com/pt/',
      );
    }
  });

  it('preserves query parameters and hash fragments', () => {
    const base = 'https://hosting.example.com/deploy?utm_source=demo#plans';
    expect(resolveCommercialBannerUrl(base, 'en')).toBe(
      'https://hosting.example.com/deploy/?utm_source=demo#plans',
    );
    expect(resolveCommercialBannerUrl(base, 'es-AR')).toBe(
      'https://hosting.example.com/es/deploy/?utm_source=demo#plans',
    );
    expect(resolveCommercialBannerUrl(base, 'pt-BR')).toBe(
      'https://hosting.example.com/pt/deploy/?utm_source=demo#plans',
    );
  });

  it('does not duplicate an existing locale prefix', () => {
    expect(
      resolveCommercialBannerUrl('https://hosting.example.com/es/deploy', 'es-AR'),
    ).toBe('https://hosting.example.com/es/deploy/');
    expect(
      resolveCommercialBannerUrl('https://hosting.example.com/pt/deploy/', 'pt-BR'),
    ).toBe('https://hosting.example.com/pt/deploy/');
  });

  it('does not append a trailing slash to file paths', () => {
    const base = 'https://hosting.example.com/deploy.html';
    expect(resolveCommercialBannerUrl(base, 'en')).toBe(
      'https://hosting.example.com/deploy.html',
    );
    expect(resolveCommercialBannerUrl(base, 'es-AR')).toBe(
      'https://hosting.example.com/es/deploy.html',
    );
    expect(resolveCommercialBannerUrl(base, 'pt-BR')).toBe(
      'https://hosting.example.com/pt/deploy.html',
    );
  });

  it('supports explicit {locale} template token in path or query', () => {
    const pathTemplate = 'https://hosting.example.com/{locale}/deploy';
    expect(resolveCommercialBannerUrl(pathTemplate, 'en')).toBe(
      'https://hosting.example.com/en/deploy/',
    );
    expect(resolveCommercialBannerUrl(pathTemplate, 'es-AR')).toBe(
      'https://hosting.example.com/es/deploy/',
    );
    expect(resolveCommercialBannerUrl(pathTemplate, 'pt-BR')).toBe(
      'https://hosting.example.com/pt/deploy/',
    );

    const queryTemplate = 'https://hosting.example.com/deploy?lang={locale}';
    expect(resolveCommercialBannerUrl(queryTemplate, 'en')).toBe(
      'https://hosting.example.com/deploy/?lang=en',
    );
    expect(resolveCommercialBannerUrl(queryTemplate, 'es-AR')).toBe(
      'https://hosting.example.com/deploy/?lang=es',
    );
    expect(resolveCommercialBannerUrl(queryTemplate, 'pt-BR')).toBe(
      'https://hosting.example.com/deploy/?lang=pt',
    );
  });

  it('falls back to en for unknown locales and trims whitespace', () => {
    expect(
      resolveCommercialBannerUrl('  https://hosting.example.com/deploy  ', 'fr'),
    ).toBe('https://hosting.example.com/deploy/');
  });
});
