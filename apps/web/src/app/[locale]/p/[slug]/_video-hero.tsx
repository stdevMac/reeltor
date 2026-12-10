'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';

const WINDOW_MS = 60 * 60 * 1000;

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
  } catch {}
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
  } catch {}
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

export function VideoHero({
  videoUrl,
  streamableUrl,
  listingId,
  title,
  posterUrl,
  muteLabel,
  unmuteLabel,
  playLabel,
  pauseLabel,
  aiBadgeLabel,
}: {
  videoUrl?: string | null;
  streamableUrl?: string | null;
  listingId: string;
  /** Listing headline — the embed iframe's accessible name. */
  title: string;
  posterUrl?: string | null;
  // Localized accessible names for the icon-only mute toggle — the SVG
  // button's only accessible name, so it must follow the page locale.
  muteLabel: string;
  unmuteLabel: string;
  // Localized accessible names for the icon-only play/pause toggle. The hero
  // auto-loops, so WCAG 2.2.2 needs an explicit way to stop the motion.
  playLabel: string;
  pauseLabel: string;
  // D2 AI-disclosure: listing videos are always Veo-generated. Passed from
  // the server page (publicListing namespace) so this client component stays
  // translation-free.
  aiBadgeLabel: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  // The hero autoplays, so it starts playing; the play/pause events keep this
  // in sync if the OS/browser blocks autoplay or the user pauses.
  const [playing, setPlaying] = useState(true);
  const firedPlay = useRef(false);

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play();
    else el.pause();
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const handler = () => {
      setPlaying(true);
      if (firedPlay.current) return;
      const now = Date.now();
      if (!shouldFire(listingId, 'video_play', now)) return;
      firedPlay.current = true;
      markFired(listingId, 'video_play', now);
      postBeacon(listingId, 'video_play');
    };
    const onPause = () => setPlaying(false);
    el.addEventListener('play', handler);
    el.addEventListener('pause', onPause);
    return () => {
      el.removeEventListener('play', handler);
      el.removeEventListener('pause', onPause);
    };
  }, [listingId]);

  // Streamable embed via iframe
  if (streamableUrl) {
    // Extract streamable ID from URL for embed
    const streamableId = streamableUrl.replace(/.*streamable\.com\//, '').replace(/\?.*/, '');
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-[24px] border border-white/[0.06]">
        <iframe
          title={title}
          src={`https://streamable.com/e/${streamableId}?autoplay=1&muted=1`}
          className="absolute inset-0 h-full w-full"
          allow="autoplay; fullscreen"
          allowFullScreen
          style={{ border: 'none' }}
        />
        <span className={`absolute bottom-4 left-4 ${LISTING_MEDIA_BADGE}`}>
          {aiBadgeLabel}
        </span>
      </div>
    );
  }

  // Direct R2 video
  if (videoUrl) {
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-[24px] border border-white/[0.06]">
        <video
          ref={videoRef}
          autoPlay
          muted
          loop
          playsInline
          poster={posterUrl ?? undefined}
          className="h-full w-full object-cover"
        >
          <source src={videoUrl} type="video/mp4" />
        </video>
        <span className={`absolute bottom-4 left-4 ${LISTING_MEDIA_BADGE}`}>
          {aiBadgeLabel}
        </span>
        <button
          type="button"
          onClick={togglePlay}
          className="absolute bottom-4 right-[4.25rem] grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-black/50 text-white/80 backdrop-blur-sm transition hover:bg-black/70"
          aria-label={playing ? pauseLabel : playLabel}
        >
          {playing ? (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          ) : (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          onClick={toggleMute}
          className="absolute bottom-4 right-4 grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-black/50 text-white/80 backdrop-blur-sm transition hover:bg-black/70"
          aria-label={muted ? unmuteLabel : muteLabel}
        >
          {muted ? (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <line x1="23" y1="9" x2="17" y2="15" />
              <line x1="17" y1="9" x2="23" y2="15" />
            </svg>
          ) : (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
            </svg>
          )}
        </button>
      </div>
    );
  }

  return null;
}
