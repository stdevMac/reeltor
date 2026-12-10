'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Images } from '@phosphor-icons/react/dist/ssr';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';
import { Lightbox, type GalleryPhoto } from './_lightbox';

/**
 * Above-the-fold photo hero for listings without a video. Renders the
 * signature real-estate mosaic — one large photo plus a 2×2 grid of
 * thumbnails — on desktop when there are enough photos, and a single tall
 * photo on mobile (and on desktop when there are fewer than five photos).
 * Every tile, plus the floating "view all" button, opens the shared
 * full-screen Lightbox.
 */
export function PhotoHero({
  photos,
  altText,
  titleFallback,
  viewAllLabel,
  closeLabel,
  prevLabel,
  nextLabel,
}: {
  photos: GalleryPhoto[];
  altText: string;
  titleFallback: string;
  viewAllLabel: string;
  closeLabel?: string;
  prevLabel?: string;
  nextLabel?: string;
}) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const tPublic = useTranslations('publicSite');

  if (photos.length === 0) return null;

  function AiBadge({ label }: { label: string }) {
    return (
      <span className={`absolute bottom-3 left-3 z-10 ${LISTING_MEDIA_BADGE}`}>
        {label}
      </span>
    );
  }

  const hero = photos[0]!;
  const aiBadge = hero.isAiEnhanced ? (
    <AiBadge label={tPublic('aiEnhancedBadge')} />
  ) : null;
  const thumbs = photos.slice(1, 5);
  const hasMosaic = photos.length >= 5;
  const extraCount = photos.length - 5; // photos hidden behind the last mosaic tile

  const tileClass =
    'group relative block overflow-hidden bg-surface-elevated transition-opacity duration-150 ease-out hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50';

  return (
    <section className="relative">
      {/* Mobile (and any narrow viewport): a single tall hero photo. */}
      <button
        type="button"
        onClick={() => setLightboxIndex(0)}
        className={`${tileClass} h-[44vh] max-h-[400px] min-h-[280px] w-full cursor-zoom-in rounded-2xl md:hidden`}
        aria-label={viewAllLabel}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={hero.thumbUrl ?? hero.url}
          srcSet={hero.srcSet}
          sizes="100vw"
          alt={altText}
          className="h-full w-full object-cover"
          fetchPriority="high"
          loading="eager"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-canvas/75 via-transparent to-transparent" />
        {aiBadge}
      </button>

      {/* Desktop: mosaic when there are enough photos, otherwise one wide photo. */}
      {hasMosaic ? (
        <div className="hidden h-[52vh] max-h-[560px] min-h-[380px] grid-cols-4 grid-rows-2 gap-1.5 md:grid">
          <button
            type="button"
            onClick={() => setLightboxIndex(0)}
            className={`${tileClass} col-span-2 row-span-2 cursor-zoom-in rounded-l-2xl`}
            aria-label={altText}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={hero.thumbUrl ?? hero.url}
              srcSet={hero.srcSet}
              sizes="(min-width: 1180px) 560px, 50vw"
              alt={altText}
              className="h-full w-full object-cover"
              fetchPriority="high"
              loading="eager"
            />
            {aiBadge}
          </button>
          {thumbs.map((p, i) => {
            const isLast = i === thumbs.length - 1;
            const isTopRight = i === 1;
            const isBottomRight = i === 3;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setLightboxIndex(i + 1)}
                className={`${tileClass} cursor-zoom-in ${
                  isTopRight ? 'rounded-tr-2xl' : ''
                } ${isBottomRight ? 'rounded-br-2xl' : ''}`}
                aria-label={p.caption ?? altText}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.thumbUrl ?? p.url}
                  srcSet={p.srcSet}
                  sizes="(min-width: 1180px) 280px, 25vw"
                  alt={p.caption ?? titleFallback}
                  className="h-full w-full object-cover"
                  loading="lazy"
                />
                {isLast && extraCount > 0 && (
                  <span className="absolute inset-0 flex items-center justify-center bg-canvas/60 font-mono text-xl font-semibold tabular-nums text-neutral-50 backdrop-blur-[1px]">
                    +{extraCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setLightboxIndex(0)}
          className={`${tileClass} hidden h-[52vh] max-h-[560px] min-h-[380px] w-full cursor-zoom-in rounded-2xl md:block`}
          aria-label={altText}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={hero.thumbUrl ?? hero.url}
            srcSet={hero.srcSet}
            sizes="(min-width: 1180px) 1100px, 100vw"
            alt={altText}
            className="h-full w-full object-cover"
            fetchPriority="high"
            loading="eager"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-canvas/60 via-transparent to-transparent" />
          {aiBadge}
        </button>
      )}

      {/* Floating "view all photos" button — visible whenever there's more than
          one photo, on both layouts. */}
      {photos.length > 1 && (
        <button
          type="button"
          onClick={() => setLightboxIndex(0)}
          className="absolute bottom-4 right-4 z-10 inline-flex min-h-11 items-center gap-2 rounded-full border border-white/20 bg-canvas/80 px-4 text-sm font-medium text-neutral-100 backdrop-blur-md transition-colors duration-150 ease-out hover:bg-canvas/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
        >
          <Images size={16} weight="bold" aria-hidden="true" />
          {viewAllLabel}
        </button>
      )}

      <Lightbox
        photos={photos}
        index={lightboxIndex}
        onClose={() => setLightboxIndex(null)}
        onNavigate={setLightboxIndex}
        titleFallback={titleFallback}
        closeLabel={closeLabel}
        prevLabel={prevLabel}
        nextLabel={nextLabel}
      />
    </section>
  );
}
