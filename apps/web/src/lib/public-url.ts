import { env } from '@/env';
import { defaultLocale, locales } from '@reeltor/i18n';

// Runtime fallback host when APP_URL cannot be parsed. Never hardcode a
// commercial SaaS domain in the self-hosted open-source distribution.
const FALLBACK_HOST = process.env.NEXT_PUBLIC_PUBLIC_HOST?.trim() || 'localhost';

// The hostname (no scheme, no trailing slash) we display when previewing an
// agent's public profile URL or generating canonical alternates.
// SEC-12: use AUTH_URL / APP_URL for auth/callback origins; this helper is for
// display & metadata URLs.
export function publicHostName(): string {
  const override = process.env.NEXT_PUBLIC_PUBLIC_HOST?.trim();
  if (override) return override;
  try {
    const parsed = new URL(env.APP_URL);
    return parsed.host || FALLBACK_HOST;
  } catch {
    return FALLBACK_HOST;
  }
}

/** Absolute origin for public links. Plain-http installs keep `http://`. */
export function publicOrigin(): string {
  const scheme = /^http:\/\//i.test(env.APP_URL ?? '') ? 'http' : 'https';
  return `${scheme}://${publicHostName()}`;
}

export function publicProfileUrlDisplay(slug: string): string {
  return `${publicHostName()}/u/${slug}`;
}

export function publicProfileUrlPrefix(): string {
  return `${publicHostName()}/u/`;
}

// Full https:// URL — what we want to drop into a clipboard when the
// agent hits "Copy". Falls back to the displayed form if APP_URL is
// malformed.
export function publicProfileUrlAbsolute(slug: string): string {
  try {
    return new URL(`/u/${slug}`, env.APP_URL).toString();
  } catch {
    return `https://${publicProfileUrlDisplay(slug)}`;
  }
}

// Reciprocal hreflang alternates for a locale-prefixed public page.
//
// `currentLocale` is the locale the page is being rendered for; `pathAfterLocale`
// is the path that follows the `/<locale>` segment, with a leading slash and NO
// locale (e.g. `/u/jane`, `/p/abc`, `/u/jane/listings/x`). Returns a Next.js
// `alternates` object: a SELF-referencing canonical (this locale's own URL — so
// each localized variant stays independently indexable instead of being
// consolidated away to a single default) plus a `languages` map listing every
// locale variant AND `x-default`.
//
// The `languages` map is identical across every variant of a page — that
// reciprocity is what makes hreflang valid — while `canonical` is per-locale
// self-referencing, the recommended pattern for genuinely-localized pages. Hosts
// are absolute and resolved via publicHostName(), so we never leak a localhost
// canonical from a dev/CI prerender (the documented APP_URL=localhost pitfall).
export function buildLocaleAlternates(
  currentLocale: string,
  pathAfterLocale: string,
): {
  canonical: string;
  languages: Record<string, string>;
} {
  const origin = publicOrigin();
  const urlFor = (locale: string) => `${origin}/${locale}${pathAfterLocale}`;
  const languages: Record<string, string> = {};
  for (const locale of locales) {
    languages[locale] = urlFor(locale);
  }
  // x-default points crawlers without a locale match at the default rendering.
  languages['x-default'] = urlFor(defaultLocale);
  return {
    // Self-referencing canonical: an en page canonicalises to the en URL, not
    // es-AR, so Google keeps all three language variants in the index.
    canonical: urlFor(locales.includes(currentLocale as never) ? currentLocale : defaultLocale),
    languages,
  };
}

// Full https:// URL for a public listing short link (locale-prefixed).
// Used for "Copy public link" affordances on the listing detail and
// listings list. We include the locale because /p/[slug] lives under
// [locale] in the App Router.
export function publicListingUrlAbsolute(
  slug: string,
  locale: string,
): string {
  try {
    return new URL(`/${locale}/p/${slug}`, env.APP_URL).toString();
  } catch {
    return `${publicOrigin()}/${locale}/p/${slug}`;
  }
}

// Full https:// share link that drops a referral code onto the home page.
// Mirrors publicProfileUrlAbsolute's APP_URL-or-host fallback.
export function referralUrlAbsolute(code: string): string {
  try {
    const url = new URL('/', env.APP_URL);
    url.searchParams.set('ref', code);
    return url.toString();
  } catch {
    return `${publicOrigin()}/?ref=${code}`;
  }
}
