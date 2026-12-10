import { NextResponse, type NextRequest } from 'next/server';
import NextAuth from 'next-auth';
import authConfig from '@/auth.config';
import createMiddleware from 'next-intl/middleware';
import { routing } from '@/i18n/routing';
import { defaultLocale, isLocale, locales, type Locale } from '@reeltor/i18n';
import { buildCspHeader } from '@/lib/csp';
import { isProtectedPath, stripLocale } from '@/lib/protected-paths';
import { buildAuthBounce } from '@/lib/auth-bounce';
import { withPathnameHeader } from '@/lib/pathname-header';
import { assertDevBypassSafe } from '@/lib/dev-bypass-guard';

const { auth: authMiddleware } = NextAuth(authConfig);

// Standalone self-hosted auth: AUTH_SECRET alone activates session enforcement
// (Credentials auth is always available with zero third-party providers).
function isRealSecret(value: string | undefined): boolean {
  const v = (value ?? '').trim();
  return v.length > 0 && v !== 'placeholder';
}
const authIsConfigured = isRealSecret(process.env.AUTH_SECRET);

// Opt-in dev bypass: set DEV_BYPASS_AUTH=1 to skip both auth enforcement
// AND the unconfigured-redirect. ensureUser picks the first DB user. Only
// useful for design-time work against the local dev DB.
const devBypass = process.env.DEV_BYPASS_AUTH === '1';

const handleI18n = createMiddleware(routing);

const localePrefixRe = new RegExp(`^/(${locales.join('|')})(?=/|$)`);

function isApiPath(pathname: string): boolean {
  const stripped = pathname.replace(localePrefixRe, '') || '/';
  return (
    stripped === '/api' ||
    stripped.startsWith('/api/') ||
    stripped === '/trpc' ||
    stripped.startsWith('/trpc/')
  );
}

function detectLocale(pathname: string): Locale {
  const match = pathname.match(localePrefixRe);
  const candidate = match?.[1];
  return isLocale(candidate) ? candidate : defaultLocale;
}

// next-intl's cookie (localePrefix:'always' default). Used to recover the
// user's locale when a locale-less in-app URL needs one added.
const LOCALE_COOKIE = 'NEXT_LOCALE';

// `/app` and `/api/*` are excluded from the next-intl middleware (see
// isI18nManagedPath), so a locale-less in-app path like `/app/onboarding`
// is redirected to the user's locale so these URLs resolve cleanly.
function localizeBareAppPath(req: NextRequest): NextResponse | null {
  const { pathname } = req.nextUrl;
  if (pathname !== '/app' && !pathname.startsWith('/app/')) return null;
  if (localePrefixRe.test(pathname)) return null; // already localised
  const cookieLocale = req.cookies.get(LOCALE_COOKIE)?.value;
  const locale: Locale = isLocale(cookieLocale) ? cookieLocale : defaultLocale;
  const url = req.nextUrl.clone();
  url.pathname = `/${locale}${pathname}`;
  return NextResponse.redirect(url);
}

function isI18nManagedPath(pathname: string): boolean {
  if (isApiPath(pathname)) return false;
  if (pathname.startsWith('/app/') || pathname === '/app') return false;
  return true;
}

function cspHeader(): string {
  return buildCspHeader({
    isDev: process.env.NODE_ENV === 'development',
    r2Endpoint: process.env.S3_ENDPOINT ?? process.env.R2_ENDPOINT,
    r2PublicBaseUrl:
      process.env.S3_PUBLIC_BASE_URL ?? process.env.R2_PUBLIC_BASE_URL,
  });
}

// Auth gate for protected paths. Runs NextAuth (Edge) middleware purely to read
// `req.auth` and bounce unauthenticated visitors to /sign-in (or 401 on /api/*).
// i18n runs OUTSIDE this wrapper on the pristine request to avoid cross-origin
// rewrite loops when AUTH_URL differs from the internal container host.
const authGate = authMiddleware((req) => {
  const { pathname } = req.nextUrl;
  if (isProtectedPath(pathname) && !req.auth) {
    return buildAuthBounce(req);
  }
  return NextResponse.next();
});

function isRedirect(res: Response): boolean {
  return res.status >= 300 && res.status < 400;
}

// Carry any auth Set-Cookie headers (session / CSRF rotation) from the gate
// response onto the response we actually return for an allowed request.
function mergeSetCookies(from: Response, to: NextResponse): void {
  const cookies = from.headers.getSetCookie?.() ?? [];
  for (const cookie of cookies) to.headers.append('set-cookie', cookie);
}

function isAuthUiPath(pathname: string): boolean {
  const stripped = stripLocale(pathname);
  return (
    stripped === '/sign-in' ||
    stripped === '/sign-up' ||
    stripped === '/register' ||
    stripped.startsWith('/sign-in/') ||
    stripped.startsWith('/sign-up/') ||
    stripped.startsWith('/register/')
  );
}

function isLocalizedAppPath(pathname: string): boolean {
  const stripped = stripLocale(pathname);
  return stripped.startsWith('/app/') || stripped === '/app';
}

function bypassMiddleware(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const isProtectedApp =
    pathname.startsWith('/app/') ||
    pathname === '/app' ||
    isLocalizedAppPath(pathname);
  if (isProtectedApp || isAuthUiPath(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = `/${detectLocale(pathname)}`;
    url.search = '';
    return NextResponse.redirect(url);
  }
  req.headers.set('x-pathname', pathname);
  const res = isI18nManagedPath(pathname)
    ? handleI18n(req)
    : withPathnameHeader(req, pathname);
  res.headers.set('Content-Security-Policy', cspHeader());
  return res;
}

function devBypassMiddleware(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  if (isAuthUiPath(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = `/${detectLocale(pathname)}`;
    url.search = '';
    return NextResponse.redirect(url);
  }
  req.headers.set('x-pathname', pathname);
  const res = isI18nManagedPath(pathname)
    ? handleI18n(req)
    : withPathnameHeader(req, pathname);
  res.headers.set('Content-Security-Policy', cspHeader());
  return res;
}

function matchesPrefix(stripped: string, prefix: string): boolean {
  return stripped === prefix || stripped.startsWith(`${prefix}/`);
}

// SEC-08: for cookie-authenticated state-changing requests, require Origin
// (or Referer) to match AUTH_URL / APP_URL host and reject Sec-Fetch-Site: cross-site.
// SameSite=Lax blocks classic cross-site form CSRF in modern browsers; this is defense-in-depth.
function unexpectedOrigin(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const stripped = stripLocale(req.nextUrl.pathname);
  // Public webhooks and token-authenticated endpoints use signatures/tokens, not cookies.
  if (
    matchesPrefix(stripped, '/api/telegram/webhook') ||
    matchesPrefix(stripped, '/api/whatsapp/webhook') ||
    matchesPrefix(stripped, '/api/whatsapp/evolution/webhook') ||
    matchesPrefix(stripped, '/api/email/unsubscribe') ||
    matchesPrefix(stripped, '/api/listing-chat') ||
    matchesPrefix(stripped, '/api/mcp') ||
    stripped.startsWith('/api/uploads/') ||
    stripped === '/api/health' ||
    stripped === '/api/ready'
  ) {
    return false;
  }
  const needsCookie = stripped.startsWith('/app') || stripped.startsWith('/api/');
  if (!needsCookie) return false;

  const allowedHosts = new Set<string>();
  for (const envName of ['AUTH_URL', 'NEXTAUTH_URL', 'APP_URL']) {
    const raw = process.env[envName];
    if (!raw) continue;
    try {
      allowedHosts.add(new URL(raw).host.toLowerCase());
    } catch {
      /* ignore */
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    allowedHosts.add('localhost:3000');
    allowedHosts.add('127.0.0.1:3000');
  }
  if (allowedHosts.size === 0) return false;

  // Reject explicit cross-site fetches even if Origin and Referer were stripped.
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return true;
  }

  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  let requestHost: string | null = null;
  try {
    if (origin) requestHost = new URL(origin).host.toLowerCase();
    else if (referer) requestHost = new URL(referer).host.toLowerCase();
  } catch {
    return true;
  }
  if (!requestHost) return false;
  return !allowedHosts.has(requestHost);
}

// SEC-01: when AUTH_URL is pinned, reject unexpected Host and X-Forwarded-Host
// headers so trustHost cannot be abused for phishing callback/magic-link URLs.
// Read-only container liveness/readiness probes (/api/health, /api/ready) are
// exempt, and internal Docker host `web:3000` is allowed solely for
// `/api/whatsapp/evolution/webhook` (which enforces EVOLUTION_API_KEY).
function unexpectedHost(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  const stripped = stripLocale(req.nextUrl.pathname);
  if (
    (method === 'GET' || method === 'HEAD') &&
    (stripped === '/api/health' || stripped === '/api/ready')
  ) {
    return false;
  }
  const authUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? '';
  if (!authUrl) return false;
  let expectedHost: string;
  try {
    expectedHost = new URL(authUrl).host.toLowerCase();
  } catch {
    return false;
  }
  if (!expectedHost) return false;

  const isLocalDevHost = (candidate: string): boolean =>
    process.env.NODE_ENV !== 'production' &&
    (candidate.startsWith('localhost') || candidate.startsWith('127.0.0.1'));

  const isEvolutionWebhook =
    method === 'POST' && matchesPrefix(stripped, '/api/whatsapp/evolution/webhook');

  // Always validate X-Forwarded-Host when present because Auth.js (trustHost: true)
  // prefers X-Forwarded-Host when building OAuth/magic-link callback URLs.
  const forwardedHost = (req.headers.get('x-forwarded-host') ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (forwardedHost && !isLocalDevHost(forwardedHost) && forwardedHost !== expectedHost) {
    return true;
  }

  const host = (req.headers.get('host') ?? req.nextUrl.host ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (!host) return false;
  if (isLocalDevHost(host)) return false;
  if (isEvolutionWebhook && host === 'web:3000') {
    return false;
  }
  return host !== expectedHost;
}

export default async function middleware(req: NextRequest, evt: unknown) {
  if (devBypass) {
    assertDevBypassSafe();
  }
  if (unexpectedHost(req)) {
    return new NextResponse('Invalid host', { status: 400 });
  }
  if (unexpectedOrigin(req)) {
    return new NextResponse('Invalid origin', { status: 403 });
  }
  const localized = localizeBareAppPath(req);
  if (localized) return localized;
  if (devBypass) return devBypassMiddleware(req);
  if (!authIsConfigured) return bypassMiddleware(req);

  const { pathname } = req.nextUrl;

  req.headers.set('x-pathname', pathname);
  const res = isI18nManagedPath(pathname)
    ? handleI18n(req)
    : withPathnameHeader(req, pathname);
  res.headers.set('Content-Security-Policy', cspHeader());

  if (isProtectedPath(pathname)) {
    // @ts-expect-error — NextAuth's middleware signature is loose at the boundary.
    const gateRes: Response = await authGate(req, evt);
    if (isRedirect(gateRes) || gateRes.status === 401) return gateRes;
    mergeSetCookies(gateRes, res);
  }

  return res;
}

export const config = {
  matcher: ['/((?!_next|\\.well-known|.*\\..*).*)', '/(api|trpc)(.*)'],
};
