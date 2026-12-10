'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';

// A minimal client-side video player for the /v/[slug] public page.
// Single mute toggle (bottom-right, matching /p/'s VideoHero). Autoplay-muted.
// No native controls — no competing affordances.
export function VideoPlayerV({
  videoUrl,
  muteLabel,
  unmuteLabel,
  playLabel,
  pauseLabel,
  aiBadgeLabel,
}: {
  videoUrl: string;
  muteLabel: string;
  unmuteLabel: string;
  // Localized accessible names for the icon-only play/pause toggle. The player
  // auto-loops, so WCAG 2.2.2 needs an explicit way to stop the motion.
  playLabel: string;
  pauseLabel: string;
  // Listing videos are AI-generated (Veo) by definition, so this badge is
  // always shown. The label is passed from the server page (publicSite
  // namespace) since this client component has no useTranslations wiring.
  aiBadgeLabel: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  // Autoplays, so it starts playing; play/pause events keep this in sync if
  // autoplay is blocked or the user pauses.
  const [playing, setPlaying] = useState(true);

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
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
    };
  }, []);

  // When the source is a Streamable PAGE url (e.g. https://streamable.com/abc),
  // it is NOT a direct MP4 — feeding it to <source type="video/mp4"> renders a
  // permanently-broken player. Embed Streamable via its iframe instead. R2
  // master.mp4 urls fall through to the native <video> below.
  const streamableMatch = videoUrl.match(/streamable\.com\/(?:e\/)?([a-z0-9]+)/i);
  if (streamableMatch) {
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-[24px] border border-white/[0.06]">
        <iframe
          src={`https://streamable.com/e/${streamableMatch[1]}?autoplay=1&muted=1&loop=1`}
          className="absolute inset-0 h-full w-full"
          allow="autoplay; fullscreen"
          allowFullScreen
          title={aiBadgeLabel}
        />
        <span className={`absolute bottom-4 left-4 ${LISTING_MEDIA_BADGE}`}>
          {aiBadgeLabel}
        </span>
      </div>
    );
  }

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-[24px] border border-white/[0.06]">
      <video
        ref={videoRef}
        autoPlay
        muted
        loop
        playsInline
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
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <line x1="23" y1="9" x2="17" y2="15" />
            <line x1="17" y1="9" x2="23" y2="15" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
          </svg>
        )}
      </button>
    </div>
  );
}
