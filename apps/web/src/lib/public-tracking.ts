import { allowsOptionalTracking } from '@/lib/consent';

export type ListingEventKind =
  | 'view'
  | 'wa_click'
  | 'contact_open'
  | 'video_play'
  | 'share';

export type VideoEventKind =
  | 'page_view'
  | 'video_play'
  | 'video_complete'
  | 'cta_click';

const DEDUPE_WINDOW_MS = 60 * 60 * 1000; // 1h

function listingStorageKey(listingId: string, kind: ListingEventKind): string {
  return `reeltor:${kind}:${listingId}`;
}

function shouldFireListingEvent(
  listingId: string,
  kind: ListingEventKind,
  now: number,
): boolean {
  try {
    const raw = window.localStorage.getItem(listingStorageKey(listingId, kind));
    if (!raw) return true;
    const ts = Number.parseInt(raw, 10);
    if (!Number.isFinite(ts)) return true;
    return now - ts > DEDUPE_WINDOW_MS;
  } catch {
    return true;
  }
}

function markListingEventFired(
  listingId: string,
  kind: ListingEventKind,
  now: number,
): void {
  try {
    window.localStorage.setItem(
      listingStorageKey(listingId, kind),
      String(now),
    );
  } catch {
    // Private-mode Safari / blocked storage — server dedupe still absorbs bursts.
  }
}

function sendJsonBeacon(url: string, payload: unknown): void {
  const body = JSON.stringify(payload);
  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function'
    ) {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(url, blob)) {
        return;
      }
    }
  } catch {
    // Fall through to keepalive fetch.
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {
    // Analytics beacons are best-effort and must never surface errors to buyers.
  });
}

/**
 * Fires a listing conversion beacon to `/api/listings/[id]/track`, respecting
 * optional tracking consent and 1-hour client-side localStorage dedupe under
 * `reeltor:${kind}:${listingId}`. Returns `true` when the beacon was dispatched.
 */
export function trackListingEvent(
  listingId: string,
  kind: ListingEventKind,
): boolean {
  if (typeof window === 'undefined' || !listingId) return false;
  if (!allowsOptionalTracking()) return false;
  const now = Date.now();
  if (!shouldFireListingEvent(listingId, kind, now)) return false;
  markListingEventFired(listingId, kind, now);
  sendJsonBeacon(`/api/listings/${listingId}/track`, { kind });
  return true;
}

/**
 * Fires a public video share page event to `/api/public/videos/[slug]/events`,
 * respecting optional tracking consent. Returns `true` when dispatched.
 */
export function trackVideoEvent(
  videoSlug: string,
  event: VideoEventKind,
): boolean {
  if (typeof window === 'undefined' || !videoSlug) return false;
  if (!allowsOptionalTracking()) return false;
  sendJsonBeacon(`/api/public/videos/${encodeURIComponent(videoSlug)}/events`, {
    event,
  });
  return true;
}
