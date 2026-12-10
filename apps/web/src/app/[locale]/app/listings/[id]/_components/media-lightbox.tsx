'use client';

import { useCallback, useEffect } from 'react';
import { CaretLeft, CaretRight, X } from '@phosphor-icons/react';
import type { Photo } from './media-types';

// Full-screen image viewer. Esc / backdrop / × close it; ←/→ (and the arrow
// buttons) page through the gallery. Body scroll is locked while open.
export function MediaLightbox({
  photos,
  index,
  closeLabel,
  prevLabel,
  nextLabel,
  onClose,
  onNavigate,
}: {
  photos: Photo[];
  index: number;
  closeLabel: string;
  prevLabel?: string;
  nextLabel?: string;
  onClose: () => void;
  onNavigate: (i: number) => void;
}) {
  const photo = photos[index];
  const go = useCallback(
    (delta: number) => {
      const next = (index + delta + photos.length) % photos.length;
      onNavigate(next);
    },
    [index, photos.length, onNavigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [go, onClose]);

  if (!photo) return null;
  const src = photo.touchedUrl ?? photo.url ?? '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="absolute top-4 right-4 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-neutral-100 transition-colors duration-150 ease-out hover:bg-white/20"
      >
        <X size={18} weight="bold" aria-hidden="true" />
      </button>
      {photos.length > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); go(-1); }}
            aria-label={prevLabel ?? 'Previous photo'}
            className="absolute left-3 inline-flex h-11 w-11 items-center justify-center rounded-lg bg-white/10 text-neutral-100 transition-colors duration-150 ease-out hover:bg-white/20 md:left-6"
          >
            <CaretLeft size={20} weight="bold" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); go(1); }}
            aria-label={nextLabel ?? 'Next photo'}
            className="absolute right-3 inline-flex h-11 w-11 items-center justify-center rounded-lg bg-white/10 text-neutral-100 transition-colors duration-150 ease-out hover:bg-white/20 md:right-6"
          >
            <CaretRight size={20} weight="bold" aria-hidden="true" />
          </button>
        </>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={photo.caption ?? ''}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain shadow-2xl"
      />
      <span className="absolute bottom-5 left-1/2 -translate-x-1/2 rounded-md bg-canvas/80 px-3 py-1 font-mono text-xs tabular-nums text-neutral-300 backdrop-blur-md">
        {index + 1} / {photos.length}
      </span>
    </div>
  );
}
