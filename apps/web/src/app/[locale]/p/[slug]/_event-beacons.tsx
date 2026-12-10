'use client';

import { useCallback } from 'react';
import { allowsOptionalTracking } from '@/lib/consent';
import { ShareListingButton } from '@/components/public/share-listing-button';

const WINDOW_MS = 60 * 60 * 1000; // 1h

function lsKey(listingId: string, kind: string): string {
  return `reeltor:${kind}:${listingId}`;
}

function shouldFire(listingId: string, kind: string, now: number): boolean {
  try {
    const raw = window.localStorage.getItem(lsKey(listingId, kind));
    if (!raw) return true;
    const ts = Number.parseInt(raw, 10);
    if (!Number.isFinite(ts)) return true;
    return now - ts > WINDOW_MS;
  } catch {
    return true;
  }
}

function markFired(listingId: string, kind: string, now: number): void {
  try {
    window.localStorage.setItem(lsKey(listingId, kind), String(now));
  } catch {
    // ignore
  }
}

function postBeacon(listingId: string, kind: string): void {
  if (!allowsOptionalTracking()) return;
  const url = `/api/listings/${listingId}/track`;
  const body = JSON.stringify({ kind });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
  } catch {
    // fall through
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

/**
 * Native share sheet (or copy fallback) that also fires the listing `share`
 * beacon when the buyer consents to optional tracking.
 */
export function ShareListingWithBeacon({
  listingId,
  url,
  title,
  labels,
}: {
  listingId: string;
  url: string;
  title: string;
  labels: { share: string; copied: string };
}) {
  const onShared = useCallback(() => {
    if (!allowsOptionalTracking()) return;
    const now = Date.now();
    if (shouldFire(listingId, 'share', now)) {
      markFired(listingId, 'share', now);
      postBeacon(listingId, 'share');
    }
  }, [listingId]);

  return <ShareListingButton url={url} title={title} labels={labels} onShared={onShared} />;
}
