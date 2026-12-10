'use client';

/**
 * Renders an inbound voice note as an audio player + optional AI transcript.
 *
 * `src` is a same-origin `/api/whatsapp/media/[id]` URL that proxies the
 * actual storage blob — the raw Kapso signed token never reaches the DOM.
 */
export function AudioMessage({
  src,
  transcript,
}: {
  src: string;
  transcript: string | null;
}) {
  return (
    <div className="space-y-2">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio controls preload="none" src={src} className="w-full max-w-xs" />
      {transcript ? (
        <p className="text-sm text-neutral-400 italic whitespace-pre-line">{transcript}</p>
      ) : null}
    </div>
  );
}
