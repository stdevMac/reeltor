/**
 * Build the app's Content-Security-Policy header value.
 *
 * Pure and parameterised so it can be unit-tested without the Edge runtime.
 * `middleware.ts` calls it with the live env values.
 *
 * R2 media is served from one of two kinds of host, and BOTH must be
 * allowlisted in `img-src`/`media-src` or the browser blocks the asset with
 * `(blocked:csp)` even though the URL is correct:
 *   - the S3 API endpoint (`*.r2.cloudflarestorage.com`, via `R2_ENDPOINT`),
 *     used by presigned downloads, and
 *   - the public base URL (`R2_PUBLIC_BASE_URL`), which is usually a CUSTOM
 *     domain like `https://cdn.example.com` — matched by neither `*.r2.dev`
 *     nor `*.r2.cloudflarestorage.com`. This is the host that actually serves
 *     public listing photos / video outputs, so it's the important one.
 */
import { DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL } from './canonical-sample-media';

export interface CspOptions {
  isDev?: boolean;
  /** R2 S3 API endpoint, e.g. https://<account>.r2.cloudflarestorage.com */
  r2Endpoint?: string;
  /** Public base URL for browser-served media, e.g. https://cdn.example.com */
  r2PublicBaseUrl?: string;
  /**
   * Per-request CSP nonce. When provided, `'nonce-<n>'` is emitted in
   * `script-src` and `style-src` so inline scripts/styles carrying the matching
   * `nonce` attribute are allowed. `'unsafe-inline'` is STILL kept for now (it
   * is ignored by browsers that honor a nonce/hash, so this is additive and
   * backwards-compatible); removing `'unsafe-inline'` is a separate integration
   * step once every inline script/style is noncified. (L36)
   */
  nonce?: string;
}

/** Return the origin of a URL string, or '' if it can't be parsed. */
function originOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function buildCspHeader(opts: CspOptions = {}): string {
  const isDev = opts.isDev ?? false;

  // Extra R2 hosts to allowlist, beyond the static *.r2.dev /
  // *.r2.cloudflarestorage.com globs. Use origins (scheme + host) so a base
  // URL that includes a path doesn't leak the path into the CSP.
  const extraHosts = [originOf(opts.r2Endpoint), originOf(opts.r2PublicBaseUrl)]
    .filter((h, i, all) => h && all.indexOf(h) === i);
  const extra = extraHosts.length ? ` ${extraHosts.join(' ')}` : '';
  const canonicalSampleOrigin = originOf(DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL);
  const sampleHost = canonicalSampleOrigin ? ` ${canonicalSampleOrigin}` : '';

  // Optional per-request nonce, emitted ALONGSIDE 'unsafe-inline' (additive —
  // see CspOptions.nonce). A browser that honors the nonce ignores
  // 'unsafe-inline'; older ones fall back to it.
  const noncePart = opts.nonce ? ` 'nonce-${opts.nonce}'` : '';

  return [
    "default-src 'self'",
    // base-uri has NO fallback to default-src, so an injected <base href> could
    // otherwise rewrite all relative URL resolution. object-src/form-action
    // pin plugin/embed loading and form submission to same-origin. (L36/L37)
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    // frame-ancestors has NO fallback to default-src. The app is never embedded
    // (next.config.mjs sets X-Frame-Options: DENY globally); 'none' is the CSP
    // equivalent and is honored by modern browsers that ignore X-Frame-Options.
    // The /v "embedUrl" is JSON-LD metadata only — nothing iframes this app. (L37)
    "frame-ancestors 'none'",
    `script-src 'self' 'unsafe-inline'${noncePart}${isDev ? " 'unsafe-eval'" : ''} https://challenges.cloudflare.com https://static.cloudflareinsights.com`,
    `style-src 'self' 'unsafe-inline'${noncePart}`,
    `connect-src 'self' https://accounts.google.com https://challenges.cloudflare.com https://*.ingest.sentry.io https://*.r2.cloudflarestorage.com${extra}`,
    // Basemap tile servers serve the Leaflet map tiles (listing form picker +
    // public listing map) as <img>: CARTO (the default Voyager style) and OSM
    // (the no-JS iframe fallback / an alternate style).
    `img-src 'self' data: blob: https://lh3.googleusercontent.com https://*.basemaps.cartocdn.com https://*.tile.openstreetmap.org https://*.r2.dev https://*.r2.cloudflarestorage.com${sampleHost}${extra}`,
    `media-src 'self' blob: https://*.r2.dev https://*.r2.cloudflarestorage.com${sampleHost}${extra}`,
    // www.openstreetmap.org serves the public listing page's embedded map iframe.
    'frame-src https://challenges.cloudflare.com https://www.openstreetmap.org',
    "font-src 'self'",
  ].join('; ');
}
