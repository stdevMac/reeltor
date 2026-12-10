import { NextResponse, type NextRequest } from 'next/server';
import { defaultLocale, isLocale, locales, type Locale } from '@reeltor/i18n';
import { sanitizeCallbackUrl } from '@/lib/callback-url';

// Pure auth-bounce response builder, kept OUT of middleware.ts so it can be
// unit-tested without importing next-auth (whose module graph breaks under
// vitest). middleware.ts's authGate imports this.

const localePrefixRe = new RegExp(`^/(${locales.join('|')})(?=/|$)`);

function detectLocale(pathname: string): Locale {
  const match = pathname.match(localePrefixRe);
  const candidate = match?.[1];
  return isLocale(candidate) ? candidate : defaultLocale;
}

// Build the response for an unauthenticated request to a protected path.
//
// `/api/*` callers are programmatic — they fetch, they don't navigate — so a
// 307 redirect to a localized `/{locale}/sign-in` HTML page is useless (and the
// locale was always wrong: API paths carry no locale prefix, so the old
// `detectLocale(pathname)` always produced the default `es-AR`). Return a plain
// 401 JSON instead.
//
// Page routes keep the existing behavior: a locale-preserving redirect to
// `/{locale}/sign-in` so the visitor lands on a sign-in page in their language.
export function buildAuthBounce(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  if (isApiPath(pathname)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  // A7: preserve the intended destination (path + query) across sign-in.
  // localizeBareAppPath runs before this gate, so /app paths arrive already
  // locale-prefixed in production; the sanitizer keeps this open-redirect safe.
  const callbackUrl = sanitizeCallbackUrl(pathname + req.nextUrl.search);
  url.pathname = `/${detectLocale(pathname)}/sign-in`;
  url.search = '';
  if (callbackUrl && callbackUrl !== '/') {
    url.searchParams.set('callbackUrl', callbackUrl);
  }
  return NextResponse.redirect(url);
}

function isApiPath(pathname: string): boolean {
  const stripped = pathname.replace(localePrefixRe, '');
  return stripped.startsWith('/api/') || stripped === '/api';
}
