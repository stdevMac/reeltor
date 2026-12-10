import { describe, it, expect } from 'vitest';
import { buildCspHeader } from './csp';

describe('buildCspHeader', () => {
  it('always allowlists the built-in R2 hosts for media', () => {
    const csp = buildCspHeader({});
    expect(csp).toMatch(/img-src[^;]*https:\/\/\*\.r2\.dev/);
    expect(csp).toMatch(/img-src[^;]*https:\/\/\*\.r2\.cloudflarestorage\.com/);
    expect(csp).toMatch(/media-src[^;]*https:\/\/\*\.r2\.dev/);
  });

  it('serves default sample media from same-origin when external CDN env is absent', () => {
    const directives = Object.fromEntries(
      buildCspHeader({})
        .split('; ')
        .map((directive) => {
          const [name, ...sources] = directive.split(' ');
          return [name, sources];
        }),
    );

    expect(directives['img-src']).toContain("'self'");
    expect(directives['media-src']).toContain("'self'");
    expect(directives['connect-src']).not.toContain('https://cdn.example.com');
    expect(directives['img-src']).not.toContain('https://*.example.com');
    expect(directives['media-src']).not.toContain('https://*.example.com');
  });

  it('ignores an invalid public base URL without throwing and keeps same-origin media allowed', () => {
    const csp = buildCspHeader({ r2PublicBaseUrl: 'not a url' });
    expect(csp).toMatch(/img-src[^;]*'self'/);
    expect(csp).toMatch(/media-src[^;]*'self'/);
  });

  it('allowlists Google OAuth avatars in img-src only', () => {
    const csp = buildCspHeader({});
    const directives = Object.fromEntries(
      csp.split('; ').map((directive) => {
        const [name, ...sources] = directive.split(' ');
        return [name, sources];
      }),
    );

    expect(directives['img-src']).toContain('https://lh3.googleusercontent.com');
    for (const [name, sources] of Object.entries(directives)) {
      if (name !== 'img-src') {
        expect(sources).not.toContain('https://lh3.googleusercontent.com');
      }
    }
  });

  it('allowlists the R2 public base URL origin in img-src and media-src', () => {
    // Photos/videos are served from the custom domain in R2_PUBLIC_BASE_URL.
    // Neither *.r2.dev nor *.r2.cloudflarestorage.com matches a custom domain,
    // so without this the browser blocks the asset with (blocked:csp).
    const csp = buildCspHeader({ r2PublicBaseUrl: 'https://cdn.example.com' });
    expect(csp).toMatch(/img-src[^;]*https:\/\/cdn\.example\.com/);
    expect(csp).toMatch(/media-src[^;]*https:\/\/cdn\.example\.com/);
    expect(csp).toMatch(/connect-src[^;]*https:\/\/cdn\.example\.com/);
  });

  it('uses only the origin of R2_PUBLIC_BASE_URL, dropping any path', () => {
    const csp = buildCspHeader({ r2PublicBaseUrl: 'https://cdn.example.com/uploads' });
    expect(csp).toMatch(/img-src[^;]*https:\/\/cdn\.example\.com(?:\s|;)/);
    expect(csp).not.toMatch(/cdn\.example\.com\/uploads/);
  });

  it('also allowlists the R2 S3 endpoint when set', () => {
    const csp = buildCspHeader({
      r2Endpoint: 'https://abc123.r2.cloudflarestorage.com',
    });
    expect(csp).toMatch(/connect-src[^;]*https:\/\/abc123\.r2\.cloudflarestorage\.com/);
  });

  it('ignores an unparseable R2_PUBLIC_BASE_URL rather than throwing', () => {
    expect(() => buildCspHeader({ r2PublicBaseUrl: 'not a url' })).not.toThrow();
  });

  it('includes unsafe-eval in script-src only in dev', () => {
    expect(buildCspHeader({ isDev: true })).toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(buildCspHeader({ isDev: false })).not.toMatch(/'unsafe-eval'/);
  });

  it('allowlists Cloudflare Web Analytics when the deployment injects Insights', () => {
    expect(buildCspHeader({})).toMatch(
      /script-src[^;]*https:\/\/static\.cloudflareinsights\.com/,
    );
  });

  it('allowlists the OpenStreetMap embed in frame-src (public listing map)', () => {
    // The public map is an osm.org embed iframe; without this the browser
    // blocks it with "This content is blocked" and no map ever shows.
    expect(buildCspHeader({})).toMatch(
      /frame-src[^;]*https:\/\/www\.openstreetmap\.org/,
    );
  });

  it('allowlists OSM tile servers in img-src (no-JS iframe fallback / alt style)', () => {
    expect(buildCspHeader({})).toMatch(
      /img-src[^;]*https:\/\/\*\.tile\.openstreetmap\.org/,
    );
  });

  it('allowlists CARTO basemap tiles in img-src (default Voyager style)', () => {
    // The Leaflet maps (form picker + public listing map) load CARTO Voyager
    // tiles as <img> from *.basemaps.cartocdn.com.
    expect(buildCspHeader({})).toMatch(
      /img-src[^;]*https:\/\/\*\.basemaps\.cartocdn\.com/,
    );
  });

  // L36 / L37 — directive hardening.
  it("emits base-uri 'self' (no fallback to default-src, so it must be explicit)", () => {
    expect(buildCspHeader({})).toMatch(/(^|;\s*)base-uri 'self'(;|$)/);
  });

  it("emits object-src 'none'", () => {
    expect(buildCspHeader({})).toMatch(/(^|;\s*)object-src 'none'(;|$)/);
  });

  it("emits form-action 'self'", () => {
    expect(buildCspHeader({})).toMatch(/(^|;\s*)form-action 'self'(;|$)/);
  });

  it("emits frame-ancestors 'none' (reinforces the global X-Frame-Options: DENY)", () => {
    // frame-ancestors has no fallback to default-src; without it, modern
    // browsers that prefer CSP over X-Frame-Options would lose the anti-clickjack
    // guarantee. The app sets X-Frame-Options: DENY globally (next.config.mjs),
    // so 'none' matches that — the app is never meant to be framed anywhere.
    expect(buildCspHeader({})).toMatch(/(^|;\s*)frame-ancestors 'none'(;|$)/);
  });

  // L36 — nonce-capable builder (the unsafe-inline REMOVAL is a later
  // integration step; for now the nonce is ADDED alongside unsafe-inline).
  it('keeps unsafe-inline in script-src/style-src when no nonce is given', () => {
    const csp = buildCspHeader({});
    expect(csp).toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toMatch(/style-src[^;]*'unsafe-inline'/);
    expect(csp).not.toMatch(/'nonce-/);
  });

  it('emits a nonce in script-src AND style-src when a nonce is provided', () => {
    const csp = buildCspHeader({ nonce: 'abc123XYZ' });
    expect(csp).toMatch(/script-src[^;]*'nonce-abc123XYZ'/);
    expect(csp).toMatch(/style-src[^;]*'nonce-abc123XYZ'/);
  });

  it('still includes unsafe-inline alongside the nonce (removal is deferred)', () => {
    const csp = buildCspHeader({ nonce: 'abc123XYZ' });
    expect(csp).toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toMatch(/style-src[^;]*'unsafe-inline'/);
  });
});
