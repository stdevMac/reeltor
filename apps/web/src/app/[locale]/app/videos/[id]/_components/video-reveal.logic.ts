/**
 * Pure decision logic for "The Reveal" — the video-ready celebration moment.
 *
 * Kept framework-free so it can be unit-tested in the node-env Vitest suite
 * without a DOM. The React component (`video-reveal.tsx`) is a thin shell over
 * these functions.
 */

import { buildWhatsAppShareText } from '../../../_components/share-text';

/** URL-driven override. `none` means "no override, use the normal rules". */
export type RevealForce = 'on' | 'off' | 'none';

/** localStorage key that marks a given video's reveal as already played. */
export function revealStorageKey(videoId: string): string {
  return `reeltor:reveal:${videoId}`;
}

/**
 * Normalize the `?reveal=` query param into a {@link RevealForce}.
 * `1`/`true`/`on` → on, `0`/`false`/`off` → off, anything else → none.
 */
export function parseRevealForce(raw: string | null | undefined): RevealForce {
  if (raw == null) return 'none';
  const v = raw.toLowerCase();
  if (v === '1' || v === 'true' || v === 'on') return 'on';
  if (v === '0' || v === 'false' || v === 'off') return 'off';
  return 'none';
}

/**
 * How long after a video finishes rendering the reveal may still fire. The
 * per-device guard alone is not enough: an agent opening a months-old reel on
 * a new phone would otherwise be told they "just made" it.
 */
export const REVEAL_FRESHNESS_MS = 24 * 60 * 60 * 1000;

export interface ShouldRevealArgs {
  /** Current video status (`'ready'` is the only celebratable state). */
  status: string;
  /** Whether the per-video localStorage guard is already set on this device. */
  alreadyCelebrated: boolean;
  /** URL override; defaults to `'none'`. */
  force?: RevealForce;
  /**
   * When the render completed (ISO string or epoch ms). `undefined` skips the
   * freshness check for callers that don't know; `null` (a ready row with no
   * completion stamp) counts as stale.
   */
  completedAt?: string | number | null;
  /** Clock override for tests; defaults to `Date.now()`. */
  now?: number;
}

export function isFreshCompletion(
  completedAt: string | number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (completedAt === undefined) return true;
  if (completedAt === null) return false;
  const t = typeof completedAt === 'number' ? completedAt : Date.parse(completedAt);
  if (!Number.isFinite(t)) return false;
  return now - t <= REVEAL_FRESHNESS_MS;
}

/**
 * Decide whether to play the reveal on mount.
 *
 * Order matters: the URL override wins so a founder can re-watch the moment
 * (`?reveal=1`) or silence it (`?reveal=0`) regardless of guard/status. Absent
 * an override, only a ready video that finished recently and hasn't been
 * celebrated on this device fires — so revisiting a finished reel is silent.
 */
export function shouldRevealOnLoad({
  status,
  alreadyCelebrated,
  force = 'none',
  completedAt,
  now,
}: ShouldRevealArgs): boolean {
  if (force === 'on') return true;
  if (force === 'off') return false;
  if (status !== 'ready') return false;
  if (alreadyCelebrated) return false;
  return isFreshCompletion(completedAt, now);
}

export interface WhatsAppShareArgs {
  /** Public reel URL. When null, the share CTA must be hidden (no dead links). */
  url: string | null;
  /** Listing address, used in the default message. May be empty. */
  address: string;
  /**
   * Optional message template. Supports `{address}` and `{url}` placeholders.
   * When omitted, defaults to `"{address} · {url}"` (or just the url if the
   * address is empty).
   */
  message?: string;
}

/**
 * Build a `wa.me` share link with a pre-filled, fully percent-encoded message.
 * Returns null when there's no public url so callers never render a dead CTA.
 */
export function buildWhatsAppShare({
  url,
  address,
  message,
}: WhatsAppShareArgs): string | null {
  if (!url) return null;

  const text = message
    ? message.replaceAll('{address}', address).replaceAll('{url}', url)
    : buildWhatsAppShareText({ address, url });

  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
