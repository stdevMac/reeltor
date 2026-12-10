'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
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
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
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
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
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
          className="absolute bottom-4 right-[4.25rem] grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-canvas/75 text-neutral-100 backdrop-blur-sm transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          aria-label={playing ? pauseLabel : playLabel}
        >
          {playing ? (
            <Pause size={16} weight="fill" aria-hidden="true" />
          ) : (
            <Play size={16} weight="fill" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={toggleMute}
          className="absolute bottom-4 right-4 grid h-11 w-11 place-items-center rounded-full border border-white/20 bg-canvas/75 text-neutral-100 backdrop-blur-sm transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          aria-label={muted ? unmuteLabel : muteLabel}
        >
          {muted ? (
            <SpeakerSlash size={16} aria-hidden="true" />
          ) : (
            <SpeakerHigh size={16} aria-hidden="true" />
          )}
        </button>
      </div>
    );
  }

  return null;
}
