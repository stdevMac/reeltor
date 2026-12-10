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
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
      {photo && src ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={photo.caption ?? ''} className="h-full w-full object-cover" />
          {isCover && (
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-canvas/80 px-2.5 py-1 text-xs font-medium text-sand-100 backdrop-blur-md">
              <Star size={12} weight="fill" aria-hidden="true" />
              {labels.cover}
            </span>
          )}
          <button
            type="button"
            onClick={onEnlarge}
            title={labels.enlarge}
            aria-label={labels.enlarge}
            className="absolute bottom-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-canvas/80 text-neutral-100 backdrop-blur-md transition-colors duration-150 ease-out hover:bg-canvas"
          >
            <ArrowsOutSimple size={16} weight="bold" aria-hidden="true" />
          </button>
        </>
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-neutral-400">
          {labels.empty}
        </div>
      )}
    </div>
  );
}
