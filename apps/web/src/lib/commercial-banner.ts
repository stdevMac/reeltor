import type { Locale } from '@reeltor/i18n';
import { env } from '@/env';

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:']);
const LOCALE_TOKEN_RE = /(?:\{locale\}|%7Blocale%7D)/gi;

const TEMPLATE_LOCALE_SEGMENT: Record<Locale, string> = {
  en: 'en',
  'es-AR': 'es',
  'pt-BR': 'pt',
};

const PATH_LOCALE_PREFIX: Record<Locale, string> = {
  en: '',
  'es-AR': 'es',
  'pt-BR': 'pt',
};

function normalizeLocale(locale: Locale | string): Locale {
  if (locale === 'es-AR' || locale === 'pt-BR' || locale === 'en') {
    return locale;
  }
  return 'en';
}

function hasFileExtension(pathname: string): boolean {
  const lastSegment = pathname.split('/').pop() ?? '';
  return /\.[a-z0-9]{1,8}$/i.test(lastSegment);
}

function normalizePathname(pathname: string): string {
  const collapsed = pathname.replace(/\/{2,}/g, '/');
  const withLeading = collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
  if (withLeading === '/' || withLeading.endsWith('/') || hasFileExtension(withLeading)) {
    return withLeading;
  }
  return `${withLeading}/`;
}

/**
 * Resolves the localized external URL for the env-gated commercial banner.
 *
 * Returns `null` whenever `rawUrl` is unset, blank, invalid, or uses a
 * non-http(s) protocol so self-hosted instances never emit commercial links.
 *
 * - Without `{locale}`: `en` keeps the base path (with a clean trailing slash),
 *   `es-AR` prefixes `/es`, and `pt-BR` prefixes `/pt`.
 * - With `{locale}`: substitutes `en`, `es`, or `pt` directly without adding an
 *   extra path prefix.
 */
export function resolveCommercialBannerUrl(
  rawUrl: string | undefined | null,
  locale: Locale | string,
): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;

  const resolvedLocale = normalizeLocale(locale);
  const usesTemplate = LOCALE_TOKEN_RE.test(trimmed);
  LOCALE_TOKEN_RE.lastIndex = 0;

  const candidate = usesTemplate
    ? trimmed.replace(LOCALE_TOKEN_RE, TEMPLATE_LOCALE_SEGMENT[resolvedLocale])
    : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  const normalizedPath = normalizePathname(parsed.pathname);

  if (usesTemplate) {
    parsed.pathname = normalizedPath;
    return parsed.toString();
  }

  const prefix = PATH_LOCALE_PREFIX[resolvedLocale];
  if (!prefix) {
    parsed.pathname = normalizedPath;
    return parsed.toString();
  }

  const prefixSegment = `/${prefix}`;
  if (
    normalizedPath === `${prefixSegment}/` ||
    normalizedPath.startsWith(`${prefixSegment}/`)
  ) {
    parsed.pathname = normalizedPath;
  } else {
    parsed.pathname = `${prefixSegment}${normalizedPath}`;
  }

  return parsed.toString();
}

/**
 * Server-only helper returning the localized commercial banner URL from
 * `COMMERCIAL_BANNER_URL`, or `null` when disabled (default).
 */
export function getCommercialBannerUrl(locale: Locale): string | null {
  return resolveCommercialBannerUrl(env.COMMERCIAL_BANNER_URL, locale);
}
