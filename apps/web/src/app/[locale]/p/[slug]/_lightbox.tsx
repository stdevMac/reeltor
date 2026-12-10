'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { LISTING_EYEBROW, LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';

export interface GalleryPhoto {
  id: string;
  /** Full-size object — lightbox fallback, JSON-LD, video poster. */
  url: string;
  /** ~480px resized variant for tiles; falls back to `url` when absent. */
  thumbUrl?: string;
  /** Responsive candidates (480/960/1600) from the public photo resizer. */
  srcSet?: string;
  caption: string | null;
  roomTag: string | null;
  isAiEnhanced: boolean;
}

/**
 * Full-screen photo viewer shared by the hero mosaic and the in-content
 * gallery. Controlled: the parent owns `index` (an index into `photos`) and
 * `index === null` means closed. Handles Esc/←/→ keyboard nav and locks body
 * scroll while open so the page behind doesn't move under the overlay.
 */
export function Lightbox({
  photos,
  index,
  onClose,
  onNavigate,
  titleFallback,
  closeLabel,
  prevLabel,
  nextLabel,
}: {
  photos: GalleryPhoto[];
  index: number | null;
  onClose: () => void;
  onNavigate: (next: number) => void;
  titleFallback: string;
  closeLabel?: string;
  prevLabel?: string;
  nextLabel?: string;
}) {
  const tPublic = useTranslations('publicSite');
  const open = index !== null;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const next = useCallback(() => {
    if (index === null) return;
    onNavigate((index + 1) % photos.length);
  }, [index, photos.length, onNavigate]);

  const prev = useCallback(() => {
    if (index === null) return;
    onNavigate((index - 1 + photos.length) % photos.length);
  }, [index, photos.length, onNavigate]);

  // Modal focus management: save the trigger, move focus to Close on open,
  // trap Tab within the dialog, and restore focus to the trigger on close —
  // mirrors the MoreSheet pattern so keyboard users don't tab through to the
  // page behind the overlay (WCAG 2.4.3). Esc/arrow nav is handled below.
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const focusables = (): HTMLElement[] =>
      dialogRef.current
        ? Array.from(
            dialogRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'ArrowRight') {
        next();
        return;
      }
      if (e.key === 'ArrowLeft') {
        prev();
        return;
      }
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && !!dialogRef.current?.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      restoreFocusRef.current?.focus?.();
    };
  }, [open, onClose, next, prev]);

  if (index === null) return null;
  const current = photos[index];
  if (!current) return null;

  const positionLabel = tPublic('galleryPosition', {
    n: index + 1,
    total: photos.length,
  });

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[100] flex flex-col bg-black/95 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={positionLabel}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex items-center justify-between gap-4 px-5 py-4 text-neutral-200">
        <span className={`font-mono tabular-nums ${LISTING_EYEBROW}`}>
          {positionLabel}
        </span>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out hover:border-white/30 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
        >
          {closeLabel ?? 'Close'}
        </button>
      </div>
      <div
        className="relative flex flex-1 items-center justify-center px-4 pb-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {photos.length > 1 && (
          <button
            type="button"
            onClick={prev}
            aria-label={prevLabel ?? 'Previous'}
            className="absolute left-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/15 bg-canvas/70 text-neutral-100 transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            <CaretLeft size={18} aria-hidden="true" />
          </button>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current.url}
          srcSet={current.srcSet}
          sizes="100vw"
          alt={current.caption ?? titleFallback}
          className="max-h-full max-w-full rounded-xl object-contain"
        />
        {current.isAiEnhanced && (
          <span className={`absolute bottom-3 left-4 ${LISTING_MEDIA_BADGE}`}>
            {tPublic('aiEnhancedBadge')}
          </span>
        )}
        {photos.length > 1 && (
          <button
            type="button"
            onClick={next}
            aria-label={nextLabel ?? 'Next'}
            className="absolute right-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/15 bg-canvas/70 text-neutral-100 transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            <CaretRight size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {current.caption && (
        <div className="px-5 pb-6 text-center text-sm text-neutral-300">
          {current.caption}
        </div>
      )}
    </div>
  );
}
