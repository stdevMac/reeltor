'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';

// Compass/Airbnb-style gallery: hero photo above the fold, a small
// thumbnail strip beneath it, and a full-screen overlay when the user
// clicks. Keyboard navigation (← → Esc) inside the overlay; a tiny
// "3 / 12" position counter so the visitor knows how deep they are.

/** Hero frame width: the 1100px container minus its padding, else edge to edge. */
export const HERO_SIZES = '(min-width: 1180px) 1020px, calc(100vw - 48px)';

export interface GalleryPhoto {
  id: string;
  /** Full-size object — lightbox, JSON-LD, video poster. */
  url: string;
  /** ~160px variant for the thumbnail strip. */
  thumbUrl?: string;
  /** Responsive candidates for the hero frame. */
  heroSrcSet?: string;
  caption: string | null;
  roomTag: string | null;
  isAiEnhanced: boolean;
}

export interface GalleryLabels {
  openLabel: string;
  closeLabel: string;
  prevLabel: string;
  nextLabel: string;
  roomTagLabels: Record<string, string>;
  allFilterLabel: string;
}

export function ListingGallery({
  photos,
  titleFallback,
  labels,
}: {
  photos: GalleryPhoto[];
  titleFallback: string;
  labels: GalleryLabels;
}) {
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  // Single source of truth for "which photo is shown" — an index into the
  // currently-filtered subset (visiblePhotos). The hero, thumbnail strip, and
  // the full-screen lightbox all read/advance this one index so the lightbox
  // stays inside the active room-tag filter instead of escaping to all photos.
  const [activeVisible, setActiveVisible] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const groups = useMemo(() => {
    const map = new Map<string, GalleryPhoto[]>();
    for (const p of photos) {
      const tag = p.roomTag ?? 'general';
      const arr = map.get(tag) ?? [];
      arr.push(p);
      map.set(tag, arr);
    }
    return map;
  }, [photos]);

  const visiblePhotos = activeGroup
    ? (groups.get(activeGroup) ?? photos)
    : photos;

  // Together: with the old index the shorter list has no such photo.
  const filterBy = (group: string | null) => {
    setActiveGroup(group);
    setActiveVisible(0);
  };

  // Clamp visible index
  useEffect(() => {
    if (activeVisible >= visiblePhotos.length) setActiveVisible(0);
  }, [activeVisible, visiblePhotos.length]);

  // Lightbox navigation cycles within the currently-filtered subset so the
  // "n / N" counter and next/prev stay consistent with the active room tag.
  const next = useCallback(
    () => setActiveVisible((i) => (i + 1) % visiblePhotos.length),
    [visiblePhotos.length],
  );
  const prev = useCallback(
    () =>
      setActiveVisible(
        (i) => (i - 1 + visiblePhotos.length) % visiblePhotos.length,
      ),
    [visiblePhotos.length],
  );

  // Same modal contract as the /p Lightbox: focus lands on Close, Tab cycles
  // inside the overlay, the page behind stops scrolling, and focus returns to
  // the thumbnail that opened it (WCAG 2.4.3).
  useEffect(() => {
    if (!overlayOpen) return;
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
        setOverlayOpen(false);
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
  }, [overlayOpen, next, prev]);

  // H3: localize the "n / total" counter via next-intl directly so the
  // ICU placeholders ({n}, {total}) are passed through t() instead of
  // string-replaced after the fact (which used to throw FORMATTING_ERROR
  // on every server render).
  const tPublic = useTranslations('publicSite');

  if (photos.length === 0) return null;
  const currentVisible = visiblePhotos[activeVisible] ?? visiblePhotos[0]!;
  const position = tPublic('galleryPosition', {
    n: activeVisible + 1,
    total: visiblePhotos.length,
  });

  return (
    <div className="mt-10">
      {groups.size > 1 && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => filterBy(null)}
            className={`min-h-10 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 ${
              activeGroup === null
                ? 'border-sand-300/50 bg-sand-200/10 text-sand-100'
                : 'border-white/[0.08] bg-surface text-neutral-300 hover:border-white/[0.16] hover:text-neutral-100'
            }`}
          >
            {labels.allFilterLabel}
          </button>
          {Array.from(groups.keys()).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => filterBy(tag)}
              className={`min-h-10 rounded-full border px-3.5 py-1.5 text-xs font-medium tabular-nums transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 ${
                activeGroup === tag
                  ? 'border-sand-300/50 bg-sand-200/10 text-sand-100'
                  : 'border-white/[0.08] bg-surface text-neutral-300 hover:border-white/[0.16] hover:text-neutral-100'
              }`}
            >
              {labels.roomTagLabels[tag] ?? tag} · {groups.get(tag)!.length}
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          setOverlayOpen(true);
        }}
        aria-label={labels.openLabel}
        data-testid="listing-gallery-trigger"
        className="relative block w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={currentVisible.url}
          srcSet={currentVisible.heroSrcSet}
          sizes={HERO_SIZES}
          alt={currentVisible.caption ?? titleFallback}
          className="aspect-[4/3] w-full object-cover"
          fetchPriority="high"
          loading="eager"
        />
        {currentVisible.isAiEnhanced && (
          <span className={`absolute bottom-3 left-4 ${LISTING_MEDIA_BADGE}`}>
            {tPublic('aiEnhancedBadge')}
          </span>
        )}
      </button>

      {visiblePhotos.length > 1 && (
        <ul
          className="mt-3 grid grid-cols-5 gap-2 sm:grid-cols-8"
          role="list"
        >
          {visiblePhotos.map((p, i) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  setActiveVisible(i);
                  setOverlayOpen(true);
                }}
                aria-current={i === activeVisible ? 'true' : undefined}
                aria-label={tPublic('galleryThumbnail', {
                  n: i + 1,
                  total: visiblePhotos.length,
                })}
                className={
                  'block w-full overflow-hidden rounded-lg transition-opacity duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 ' +
                  (i === activeVisible
                    ? 'ring-2 ring-sand-200'
                    : 'opacity-70 hover:opacity-100')
                }
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.thumbUrl ?? p.url}
                  alt={p.caption ?? titleFallback}
                  className="aspect-square w-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
              </button>
            </li>
          ))}
        </ul>
      )}

      {overlayOpen && (
        <div
          ref={dialogRef}
          className="fixed inset-0 z-50 flex flex-col bg-black/95 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={currentVisible.caption ?? titleFallback}
          onClick={(e) => {
            if (e.target === e.currentTarget) setOverlayOpen(false);
          }}
        >
          <div className="flex items-center justify-between gap-4 px-5 py-4 text-neutral-200">
            <span className="font-mono text-xs tabular-nums text-neutral-400">
              {position}
            </span>
            <button
              ref={closeRef}
              type="button"
              onClick={() => setOverlayOpen(false)}
              className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out hover:border-white/30 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {labels.closeLabel}
            </button>
          </div>
          <div className="relative flex flex-1 items-center justify-center px-4 pb-6">
            {visiblePhotos.length > 1 && (
              <button
                type="button"
                onClick={prev}
                aria-label={labels.prevLabel}
                className="absolute left-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/15 bg-canvas/70 text-neutral-100 transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                <CaretLeft size={18} aria-hidden="true" />
              </button>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={currentVisible.url}
              alt={currentVisible.caption ?? titleFallback}
              className="max-h-full max-w-full rounded-xl object-contain"
            />
            {currentVisible.isAiEnhanced && (
              <span className={`absolute bottom-3 left-4 ${LISTING_MEDIA_BADGE}`}>
                {tPublic('aiEnhancedBadge')}
              </span>
            )}
            {visiblePhotos.length > 1 && (
              <button
                type="button"
                onClick={next}
                aria-label={labels.nextLabel}
                className="absolute right-4 z-10 grid h-11 w-11 place-items-center rounded-full border border-white/15 bg-canvas/70 text-neutral-100 transition-colors duration-150 ease-out hover:bg-canvas/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                <CaretRight size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
