'use client';

import { useCallback, useRef, useState } from 'react';
import Image from 'next/image';

interface BeforeAfterSliderProps {
  beforeSrc: string;
  afterSrc: string;
  beforeLabel: string;
  afterLabel: string;
  dragLabel: string;
  alt: string;
  width: number;
  height: number;
}

export function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeLabel,
  afterLabel,
  dragLabel,
  alt,
  width,
  height,
}: BeforeAfterSliderProps) {
  const [position, setPosition] = useState(50);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const updatePosition = useCallback((clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = clientX - rect.left;
    const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
    setPosition(pct);
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      dragging.current = true;
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      updatePosition(e.clientX);
    },
    [updatePosition],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      updatePosition(e.clientX);
    },
    [updatePosition],
  );

  const onPointerUp = useCallback(() => {
    dragging.current = false;
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative select-none overflow-hidden rounded-[28px] border border-sand-300/15 bg-surface shadow-[0_30px_80px_-40px_rgba(255,235,180,0.18),inset_0_1px_0_rgba(255,255,255,0.06)]"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      role="slider"
      aria-label={dragLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(position)}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') setPosition((p) => Math.max(0, p - 2));
        if (e.key === 'ArrowRight') setPosition((p) => Math.min(100, p + 2));
      }}
    >
      {/* Soft sand backdrop so the panel never flashes black before the only
          proof image paints (it used to lazy-load over the dark surface). */}
      <div className="relative aspect-square w-full bg-gradient-to-br from-sand-300/10 to-surface">
        {/* After image — full width, always visible. Stays lazy (the slider is
            below the fold, so priority would contend with the hero LCP); the
            sand backdrop above prevents the black flash on scroll-in. */}
        <Image
          src={afterSrc}
          alt={alt}
          width={width}
          height={height}
          sizes="(min-width: 1024px) 800px, 100vw"
          className="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
        />

        {/* Before image — full-size, revealed from the left via clip-path. We
            clip the visible slice instead of shrinking a wrapper, so the image
            never resizes as the handle moves (only how much of it shows does). */}
        <Image
          src={beforeSrc}
          alt=""
          width={width}
          height={height}
          sizes="(min-width: 1024px) 800px, 100vw"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
          loading="lazy"
          aria-hidden
        />

        {/* Handle line */}
        <div
          className="absolute top-0 bottom-0 z-10 w-0.5 bg-white/80 shadow-[0_0_12px_rgba(255,255,255,0.3)]"
          style={{ left: `${position}%`, transform: 'translateX(-50%)' }}
        >
          <div className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/30 bg-canvas/80 backdrop-blur-sm">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-white">
              <path d="M5 3L1 8L5 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M11 3L15 8L11 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        </div>

        {/* Labels */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 grid grid-cols-2 gap-px bg-white/[0.06]">
          <div className="bg-canvas/90 px-4 py-2.5 backdrop-blur-sm sm:py-3">
            <span className="text-[12px] font-medium uppercase tracking-[0.1em] text-sand-200 sm:text-[11px]">
              {beforeLabel}
            </span>
          </div>
          <div className="bg-canvas/90 px-4 py-2.5 text-right backdrop-blur-sm sm:py-3">
            <span className="text-[12px] font-medium uppercase tracking-[0.1em] text-sand-100 sm:text-[11px]">
              {afterLabel}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
