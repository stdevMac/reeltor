/**
 * Signed unsubscribe-token helper for promotional email (CAN-SPAM / RFC 8058).
 *
 * The two activation-nudge emails (sandbox-abandon, create-first-video) carry a
 * one-click unsubscribe link + a `List-Unsubscribe` header. Both point at
 * `/api/email/unsubscribe?token=…`. The token must be:
 *   - verifiable WITHOUT a DB lookup (the public route stays cheap + the POST
 *     one-click handler does a single idempotent UPDATE, nothing else),
 *   - unforgeable across users (an HMAC over the userId, so a recipient can't
 *     edit the link to opt OTHER people out), and
 *   - free of anything sensitive (it carries only a UUID + a locale code — both
 *     already known to the recipient; no email, name, or secret).
 *
 * Token shape:  `${b64url(payloadJson)}.${b64url(hmacSha256(payloadJson))}`
 * payload:      `{ uid: string; loc?: 'en'|'es-AR'|'pt-BR'; v: 1 }`
 *
 * Dependency-free (node:crypto only) so the pipeline package stays framework-
 * free and the worker can import it without dragging in Next.
 *
 * The HMAC key is the deployment's AUTH_SECRET. notify.ts (worker context) and
 * the web route both read it from process.env, mirroring the existing
 * AUTH_SECRET-derived salt in apps/web/src/lib/listing-events.ts. A constant
 * fallback keeps local dev / tests working when AUTH_SECRET is unset; in
 * production env.ts already refuses to boot with the placeholder AUTH_SECRET,
 * so a real secret is always present where it matters.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type UnsubscribeLocale = 'en' | 'es-AR' | 'pt-BR';

export interface UnsubscribePayload {
  /** users.id (UUID) of the recipient to suppress. */
  userId: string;
  /** Recipient locale, for the confirmation page. Optional. */
  locale?: UnsubscribeLocale;
}

interface WirePayload {
  v: 1;
  uid: string;
  loc?: UnsubscribeLocale;
}

// Constant dev/test fallback — NEVER reached in production (env.ts rejects the
// placeholder AUTH_SECRET at boot). Kept stable so signing + verifying agree
// within a process and across the worker/web split in local dev.
const FALLBACK_SECRET = 'reeltor-email-unsubscribe-dev-secret';

function secret(): string {
  return process.env.AUTH_SECRET || FALLBACK_SECRET;
}

function b64urlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function hmac(payloadB64: string): Buffer {
  return createHmac('sha256', secret()).update(payloadB64).digest();
}

function isLocale(v: unknown): v is UnsubscribeLocale {
  return v === 'en' || v === 'es-AR' || v === 'pt-BR';
}

/**
 * Sign an unsubscribe token for a user. Pure given AUTH_SECRET; safe to call in
 * the worker (where notify.ts builds the footer link) and in the web app.
 */
export function signUnsubscribeToken(payload: UnsubscribePayload): string {
  const wire: WirePayload = { v: 1, uid: payload.userId };
  if (isLocale(payload.locale)) wire.loc = payload.locale;
  const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(wire), 'utf8'));
  const sigB64 = b64urlEncode(hmac(payloadB64));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verify a token and return its payload, or null when the token is malformed,
 * tampered, signed with a different secret, or carries the wrong version. No DB
 * lookup, no throw — a forged/foreign token simply yields null.
 */
export function verifyUnsubscribeToken(
  token: string | null | undefined,
): UnsubscribePayload | null {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  // Constant-time signature compare. Length-mismatched buffers can't be
  // timingSafeEqual'd, so guard first (an early length check leaks nothing
  // useful — only that the candidate sig is the wrong length).
  let givenSig: Buffer;
  try {
    givenSig = b64urlDecode(sigB64);
  } catch {
    return null;
  }
  const expectedSig = hmac(payloadB64);
  if (givenSig.length !== expectedSig.length) return null;
  if (!timingSafeEqual(givenSig, expectedSig)) return null;

  let wire: unknown;
  try {
    wire = JSON.parse(b64urlDecode(payloadB64).toString('utf8'));
  } catch {
    return null;
  }
  if (
    typeof wire !== 'object' ||
    wire === null ||
    (wire as WirePayload).v !== 1 ||
    typeof (wire as WirePayload).uid !== 'string' ||
    (wire as WirePayload).uid.length === 0
  ) {
    return null;
  }
  const w = wire as WirePayload;
  return {
    userId: w.uid,
    ...(isLocale(w.loc) ? { locale: w.loc } : {}),
  };
}

/**
 * Build the absolute one-click unsubscribe URL (the GET footer link AND the
 * POST target referenced by the List-Unsubscribe header). Path is locale-less
 * on purpose — the route is a non-localized API endpoint; the locale rides
 * inside the signed token so the confirmation page can render in-language.
 */
export function unsubscribeUrl(appUrl: string, payload: UnsubscribePayload): string {
  const token = signUnsubscribeToken(payload);
  const base = appUrl.replace(/\/+$/, '');
  return `${base}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}
