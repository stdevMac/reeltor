// Client-only helpers for the anonymous funnel. Touch `document`/`navigator`,
// so import them ONLY from `'use client'` components. Shared by the marketing
// TeaserTracker and the public /try demo so a visitor keeps one opaque id across
// both surfaces — that id rides the rt_anon cookie into sign-up, letting the
// funnel read view join pre-signup events to the eventual `signup`.
//
// Optional tracking: beacons only fire when consent allows (`cookie_consent=all`).
// The rt_anon cookie itself is essential product storage (attribution into
// sign-up) and is only written when the visitor already has one or when a
// consented tracker needs an id.

import { allowsOptionalTracking } from '@/lib/consent';

/** Read (or lazily create + persist) the opaque rt_anon visitor id. */
export function getAnonId(): string {
  const m = document.cookie.match(/(?:^|; )rt_anon=([^;]+)/);
  if (m && m[1]) return decodeURIComponent(m[1]);
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : String(Date.now()) + Math.random().toString(16).slice(2);
  document.cookie = `rt_anon=${id}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  return id;
}

/**
 * Fire-and-forget funnel beacon with the anon id attached. Best-effort: never
 * throws, never blocks. Only the two client-observable kinds are valid here —
 * the /api/funnel/track endpoint rejects anything else.
 *
 * Gated on optional tracking consent. Without `all`, this is a pure no-op
 * (no network, no new cookie).
 */
export function trackAnon(kind: 'teaser_play' | 'sandbox_complete'): void {
  if (!allowsOptionalTracking()) return;
  try {
    const body = JSON.stringify({ kind, anonId: getAnonId() });
    if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
      navigator.sendBeacon('/api/funnel/track', new Blob([body], { type: 'application/json' }));
    } else {
      void fetch('/api/funnel/track', {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
        keepalive: true,
      });
    }
  } catch {
    /* best-effort */
  }
}
