'use client';

import { useEffect, useRef, useState } from 'react';
import { initials } from '@/lib/initials';

/**
 * Buyer-facing agent avatar with a resilient monogram fallback.
 *
 * The initials always render underneath and the photo is layered on top with
 * an empty alt (the agent's name is printed next to every avatar). A broken
 * avatar URL unmounts the image so the monogram shows instead of a clipped
 * alt-text string or Chrome's broken-image glyph inside the circle.
 *
 * `className` carries size, tone and type (e.g. "h-14 w-14 bg-white/[0.06]
 * text-[18px] font-semibold text-sand-200"); the structural classes are fixed.
 */
export function AgentAvatar({
  name,
  src,
  className,
}: {
  name: string;
  src: string | null | undefined;
  className: string;
}) {
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // A server-rendered <img> can fail before React hydrates, in which case the
  // `error` event has already fired and onError never sees it.
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, [src]);

  return (
    <div
      aria-hidden="true"
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-full ${className}`}
    >
      <span>{initials(name)}</span>
      {src && !failed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
  );
}
