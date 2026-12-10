'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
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
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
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
    <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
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
