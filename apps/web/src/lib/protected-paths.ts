import { locales } from '@reeltor/i18n';

// Pure path-classification for the auth gate, kept OUT of middleware.ts so it
// can be unit-tested without importing next-auth (whose module graph breaks
// under vitest). middleware.ts imports these.

const localePrefixRe = new RegExp(`^/(${locales.join('|')})(?=/|$)`);

export function stripLocale(pathname: string): string {
  return pathname.replace(localePrefixRe, '') || '/';
}

export const PROTECTED_PREFIXES = [
  '/app',
  '/api/videos',
  '/api/upload-url',
  '/api/me',
  '/api/voice-sample',
  '/api/whatsapp',
  // SEC-03: default-deny these authenticated surfaces at the edge so a missing
  // handler-level ensureUser/adminGuard never leaves them anonymous-reachable.
  '/api/admin',
  '/api/geo',
  '/api/search',
  '/api/viewings',
  '/api/calendar',
  '/api/ops-assistant',
  '/api/marketing',
];

export function isProtectedPath(pathname: string): boolean {
  const stripped = stripLocale(pathname);
  // Inbound WhatsApp webhooks (Meta Cloud API & Evolution QR sidecar) are
  // server-to-server callbacks authenticated by HMAC-SHA256 / EVOLUTION_API_KEY,
  // not a session cookie. They MUST be exempt before the /api/whatsapp prefix
  // below, otherwise authGate rejects them with 401.
  if (/^\/api\/whatsapp\/(?:webhook|evolution\/webhook)(\/|$)/.test(stripped)) {
    return false;
  }
  if (
    PROTECTED_PREFIXES.some((p) => stripped === p || stripped.startsWith(`${p}/`))
  ) {
    return true;
  }
  // /api/listings is protected EXCEPT the handful of endpoints the PUBLIC
  // listing page (/p/[slug]) calls anonymously:
  //   - /track           view beacon
  //   - /slots (GET)     open viewing slots for the booking form
  //   - /viewings (POST) the anonymous buyer booking itself
  //   - /viewing-request (POST) the no-open-slots fallback on the same form
  // These have no session cookie; gating them 307-redirects the fetch to
  // /sign-in and silently breaks the public booking flow. The route handlers
  // do their own per-listing validation + rate-limiting (they never trust the
  // session for authority).
  if (stripped.startsWith('/api/listings')) {
    return !/^\/api\/listings\/[^/]+\/(?:track|slots|viewings|viewing-request)\/?$/.test(
      stripped,
    );
  }
  return false;
}
