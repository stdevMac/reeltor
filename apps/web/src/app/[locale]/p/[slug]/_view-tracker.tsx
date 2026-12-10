'use client';

import { useEffect } from 'react';
import { allowsOptionalTracking, subscribeConsent } from '@/lib/consent';

const WINDOW_MS = 60 * 60 * 1000; // 1h

function lsKey(listingId: string): string {
  return `reeltor:view:${listingId}`;
}

function shouldFire(listingId: string, now: number): boolean {
  try {
    const raw = window.localStorage.getItem(lsKey(listingId));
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
    window.localStorage.setItem(lsKey(listingId), String(now));
  } catch {
    // private-mode Safari, etc.
  }
}

function postBeacon(listingId: string, kind: string): void {
  const url = `/api/listings/${listingId}/track`;
  const body = JSON.stringify({ kind });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
  } catch {
    // fall through to fetch
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

function maybeTrack(listingId: string): void {
  if (!allowsOptionalTracking()) return;
  const now = Date.now();
  if (!shouldFire(listingId, now)) return;
  markFired(listingId, now);
  postBeacon(listingId, 'view');
}

export function ViewTracker({ listingId }: { listingId: string }) {
  useEffect(() => {
    maybeTrack(listingId);
    return subscribeConsent(() => maybeTrack(listingId));
  }, [listingId]);
  return null;
}
