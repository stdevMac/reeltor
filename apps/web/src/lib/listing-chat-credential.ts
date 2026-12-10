import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/env';

/**
 * Short-lived proof that a buyer solved Turnstile for THIS chat session.
 *
 * Why this exists (H1 follow-up): the listing-chat route verifies Turnstile on
 * every POST, because a single solved token must not buy
 * MAX_AI_REPLIES_PER_SESSION billable AI replies. But Turnstile tokens are
 * single-use — re-verifying literally means re-challenging the buyer before
 * every message, which taxes the top-of-funnel surface we most want to convert.
 *
 * So: solve once, then carry a server-signed credential for a short window.
 * The credential is bound to (sessionId, listingId), which is what preserves
 * the anti-abuse property. sessionId is client-supplied, so rotating it is how
 * an attacker resets the per-session reply budget — and a rotated sessionId
 * does not match the binding, forcing a fresh CAPTCHA solve. One solve
 * therefore still buys at most one session's worth of replies.
 *
 * Delivered as an HttpOnly cookie so page scripts can neither read nor forge
 * it; the browser replays it automatically on same-origin fetches.
 */
export const CHAT_CREDENTIAL_COOKIE = 'lc_v';

/**
 * 30 minutes: comfortably longer than a real buyer Q&A (the per-session cap is
 * 8 replies) and short enough that a harvested credential is near-worthless.
 */
export const CHAT_CREDENTIAL_TTL_S = 30 * 60;

function build(sessionId: string, listingId: string, expMs: number): string {
  const payload = `v1.${sessionId}.${listingId}.${expMs}`;
  const sig = createHmac('sha256', env.AUTH_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function issueChatCredential(
  sessionId: string,
  listingId: string,
  nowMs: number = Date.now(),
): string {
  return build(sessionId, listingId, nowMs + CHAT_CREDENTIAL_TTL_S * 1000);
}

/**
 * True only for a credential this server issued, for this exact
 * (sessionId, listingId) pair, still inside its TTL.
 *
 * Verification recomputes the whole credential from the values we already
 * trust (the sessionId/listingId on the request) plus the expiry parsed from
 * the candidate, then compares the entire string in constant time. Nothing
 * inside the credential is ever parsed back out and used, so a crafted value
 * cannot smuggle a different binding past the separator handling.
 */
export function verifyChatCredential(
  credential: string | undefined | null,
  sessionId: string,
  listingId: string,
  nowMs: number = Date.now(),
): boolean {
  if (!credential) return false;
  const parts = credential.split('.');
  // v1 . sessionId . listingId . exp . sig — both ids are UUIDs, so a
  // well-formed credential always has exactly five segments.
  if (parts.length !== 5) return false;
  const expMs = Number(parts[3]);
  if (!Number.isSafeInteger(expMs)) return false;
  if (expMs <= nowMs) return false;
  // An expiry further out than one TTL cannot have been minted by us at any
  // point in the past. Defense in depth behind the HMAC (which already covers
  // exp): it bounds the damage if AUTH_SECRET ever leaks and is then rotated.
  if (expMs > nowMs + CHAT_CREDENTIAL_TTL_S * 1000) return false;

  const expected = build(sessionId, listingId, expMs);
  if (expected.length !== credential.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(credential));
  } catch {
    return false;
  }
}

/**
 * Pull the credential out of a raw Cookie header.
 *
 * Deliberately header-based rather than `NextRequest.cookies`: route tests
 * drive the handler with a plain `Request`, and the raw header is the one
 * representation both that and a real NextRequest always carry.
 */
export function readChatCredentialCookie(
  cookieHeader: string | null | undefined,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const pair of cookieHeader.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    if (pair.slice(0, eq).trim() !== CHAT_CREDENTIAL_COOKIE) continue;
    const value = pair.slice(eq + 1).trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}
