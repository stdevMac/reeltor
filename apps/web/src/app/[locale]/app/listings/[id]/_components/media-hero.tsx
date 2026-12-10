'use client';

import { ArrowsOutSimple, Star } from '@phosphor-icons/react';
import type { Photo } from './media-types';

export interface HeroLabels {
  cover: string;
  enlarge: string;
  empty: string;
}

export function MediaHero({
  photo,
  isCover,
  labels,
  onEnlarge,
}: {
  photo: Photo | null;
  isCover: boolean;
  labels: HeroLabels;
  onEnlarge: () => void;
}) {
  const src = photo ? (photo.touchedUrl ?? photo.url ?? '') : '';

  return (
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-[20px] border border-white/[0.06] bg-canvas">
      {photo && src ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={photo.caption ?? ''} className="h-full w-full object-cover" />
          {isCover && (
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-sand-100 backdrop-blur-md">
              <Star size={12} weight="fill" />
              {labels.cover}
            </span>
          )}
          <button
            type="button"
            onClick={onEnlarge}
            title={labels.enlarge}
            aria-label={labels.enlarge}
            className="absolute bottom-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-neutral-100 backdrop-blur-md transition hover:bg-black/80"
          >
            <ArrowsOutSimple size={16} weight="bold" />
          </button>
        </>
      ) : (
        <div className="flex h-full items-center justify-center font-mono text-[12px] uppercase tracking-[0.16em] text-neutral-500">
          {labels.empty}
        </div>
      )}
    </div>
  );
}
