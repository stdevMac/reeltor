'use client';

/**
 * Track 11: per-listing analytics — view beacon.
 *
 * Renders nothing. Fires a single POST /api/listings/<id>/track {kind:'view'}
 * once per (listing, browser) per hour. We use localStorage rather than a
 * cookie because the dedupe is per-device, not per-session, and the server
 * already has its own dedupe window — the localStorage gate just spares us
 * the round-trip on common re-renders (e.g. a buyer toggling the gallery
 * triggers a few client-side state changes; we don't want N beacons).
 *
 * Consent: optional tracking only. Under `unset` / `essential` this component
 * never writes localStorage and never hits the network.
 *
 * Owner skip: the public listing page is ISR and cannot call `auth()` in the
 * RSC. When `ownerUserId` is set we probe `/api/session-status` and skip the
 * beacon if the signed-in user owns the listing. Demo pages pass `skip`.
 *
 * Failure modes:
 *   - localStorage unavailable (Safari private, embedded webview): we just
 *     fire the beacon. The server-side dedupe window absorbs the result.
 *   - Network fails / endpoint 5xxs: we swallow it. View analytics is
 *     best-effort, never a blocker for the page.
 *   - sendBeacon vs fetch: prefer sendBeacon so the request survives the
 *     user immediately clicking away (common on listing pages). Fall back
 *     to fetch when sendBeacon is missing.
 */
import { useEffect } from 'react';
import { allowsOptionalTracking, subscribeConsent } from '@/lib/consent';
import { fetchSessionUserId } from '@/lib/client-session-status';

const WINDOW_MS = 60 * 60 * 1000; // 1h

function localStorageKey(listingId: string): string {
  return `reeltor:view:${listingId}`;
}

function shouldFire(listingId: string, now: number): boolean {
  try {
    const raw = window.localStorage.getItem(localStorageKey(listingId));
    if (!raw) return true;
    const ts = Number.parseInt(raw, 10);
    if (!Number.isFinite(ts)) return true;
    return now - ts > WINDOW_MS;
  } catch {
    return true;
  }
}

function markFired(listingId: string, now: number): void {
  try {
    window.localStorage.setItem(localStorageKey(listingId), String(now));
  } catch {
    // ignore — private-mode Safari, etc.
  }
}

function postBeacon(listingId: string): void {
  const url = `/api/listings/${listingId}/track`;
  const body = JSON.stringify({ kind: 'view' });
  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function'
    ) {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
  } catch {
    // fall through to fetch
  }
  // Fire-and-forget fetch. keepalive lets it survive a quick navigation.
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {
    // best-effort
  });
}

function maybeTrack(listingId: string): void {
  if (!allowsOptionalTracking()) return;
  const now = Date.now();
  if (!shouldFire(listingId, now)) return;
  markFired(listingId, now);
  postBeacon(listingId);
}

export function ViewTracker({
  listingId,
  // Demo / other surfaces that must never hit the track API.
  skip = false,
  // Listing owner's user id. When set, a matching signed-in session skips
  // the beacon so the agent previewing their own page is not counted.
  ownerUserId = null,
}: {
  listingId: string;
  skip?: boolean;
  ownerUserId?: string | null;
}) {
  useEffect(() => {
    if (skip) return;
    let cancelled = false;

    const run = () => {
      void (async () => {
        if (cancelled) return;
        if (!allowsOptionalTracking()) return;
        if (!shouldFire(listingId, Date.now())) return;
        if (ownerUserId) {
          const sessionUserId = await fetchSessionUserId();
          if (cancelled) return;
          if (sessionUserId && sessionUserId === ownerUserId) return;
        }
        maybeTrack(listingId);
      })();
    };

    run();
    // If the visitor accepts all later, fire once without a reload.
    const unsub = subscribeConsent(run);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [listingId, skip, ownerUserId]);
  return null;
}
