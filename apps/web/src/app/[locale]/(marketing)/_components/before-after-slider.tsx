'use client';

import { useCallback, useRef, useState } from 'react';
import Image from 'next/image';
import { ArrowsLeftRight } from '@phosphor-icons/react';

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
      className="relative select-none overflow-hidden rounded-2xl border border-white/[0.08] bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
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
      {/* Soft surface backdrop so the panel never flashes before the image paints. */}
      <div className="relative aspect-square w-full bg-surface-elevated">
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
          className="absolute top-0 bottom-0 z-10 w-0.5 bg-sand-200/80"
          style={{ left: `${position}%`, transform: 'translateX(-50%)' }}
        >
          <div className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-canvas/90 text-neutral-100 backdrop-blur-sm">
            <ArrowsLeftRight size={16} weight="bold" aria-hidden="true" />
          </div>
        </div>

        {/* Labels */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 grid grid-cols-2 gap-px bg-white/[0.06]">
          <div className="bg-canvas/90 px-4 py-3 backdrop-blur-sm">
            <span className="text-xs font-medium text-sand-200">
              {beforeLabel}
            </span>
          </div>
          <div className="bg-canvas/90 px-4 py-3 text-right backdrop-blur-sm">
            <span className="text-xs font-medium text-sand-100">
              {afterLabel}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
