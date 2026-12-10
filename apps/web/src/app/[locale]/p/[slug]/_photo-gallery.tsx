'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';
import { Lightbox, type GalleryPhoto } from './_lightbox';

export type { GalleryPhoto } from './_lightbox';

export function PhotoGallery({
  photos,
  titleFallback,
  roomTagLabels,
  allFilterLabel,
  closeLabel,
  prevLabel,
  nextLabel,
}: {
  photos: GalleryPhoto[];
  titleFallback: string;
  roomTagLabels?: Record<string, string>;
  allFilterLabel?: string;
  closeLabel?: string;
  prevLabel?: string;
  nextLabel?: string;
}) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  // Photos whose presigned URL failed to load (expired link, deleted object).
  // A broken tile reads as "this site is broken" to a buyer — drop it instead.
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set());
  const tPublic = useTranslations('publicSite');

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

  const grouped = activeGroup ? (groups.get(activeGroup) ?? photos) : photos;
  const visiblePhotos = grouped.filter((p) => !failedIds.has(p.id));

  const showChips = !!roomTagLabels && groups.size > 1;

  // Keep the lightbox index in range if the photo set shrinks. The lightbox
  // navigates over `visiblePhotos` (failure-filtered), so clamp against that
  // length — otherwise a tile that errors out while the lightbox is open could
  // leave the index pointing past the end (or at a now-broken image).
  useEffect(() => {
    if (lightboxIndex !== null && lightboxIndex >= visiblePhotos.length) {
      setLightboxIndex(null);
    }
  }, [lightboxIndex, visiblePhotos.length]);

  if (photos.length === 0) return null;

  return (
    <div>
      {showChips && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveGroup(null)}
            aria-pressed={activeGroup === null}
            className={`min-h-10 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 ${
              activeGroup === null
                ? 'border-sand-300/50 bg-sand-200/10 text-sand-100'
                : 'border-white/[0.08] bg-surface text-neutral-300 hover:border-white/[0.16] hover:text-neutral-100'
            }`}
          >
            {allFilterLabel ?? 'All'}
          </button>
          {Array.from(groups.keys()).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setActiveGroup(tag)}
              aria-pressed={activeGroup === tag}
              className={`min-h-10 rounded-full border px-3.5 py-1.5 text-xs font-medium tabular-nums transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 ${
                activeGroup === tag
                  ? 'border-sand-300/50 bg-sand-200/10 text-sand-100'
                  : 'border-white/[0.08] bg-surface text-neutral-300 hover:border-white/[0.16] hover:text-neutral-100'
              }`}
            >
              {roomTagLabels![tag] ?? tag} · {groups.get(tag)!.length}
            </button>
          ))}
        </div>
      )}

      {/* Grid: 2 cols mobile, 3 cols md+ */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {visiblePhotos.map((p, i) => (
          <button
            key={p.id}
            type="button"
            onClick={() =>
              setLightboxIndex(visiblePhotos.findIndex((ph) => ph.id === p.id))
            }
            aria-label={tPublic('galleryThumbnail', {
              n: i + 1,
              total: visiblePhotos.length,
            })}
            className="group relative block overflow-hidden rounded-xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={p.thumbUrl ?? p.url}
              srcSet={p.srcSet}
              sizes="(min-width: 1180px) 350px, (min-width: 640px) 33vw, 50vw"
              alt={p.caption ?? titleFallback}
              className="aspect-[4/3] w-full object-cover"
              loading="lazy"
              onError={() =>
                setFailedIds((prev) => {
                  const next = new Set(prev);
                  next.add(p.id);
                  return next;
                })
              }
            />
            {p.isAiEnhanced && (
              <span className={`absolute bottom-2 left-2 ${LISTING_MEDIA_BADGE}`}>
                {tPublic('aiEnhancedBadge')}
              </span>
            )}
          </button>
        ))}
      </div>

      <Lightbox
        photos={visiblePhotos}
        index={lightboxIndex}
        onClose={() => setLightboxIndex(null)}
        onNavigate={setLightboxIndex}
        titleFallback={titleFallback}
        closeLabel={closeLabel}
        prevLabel={prevLabel}
        nextLabel={nextLabel}
      />
    </div>
  );
}
