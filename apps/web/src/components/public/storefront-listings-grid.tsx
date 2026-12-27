'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Camera, Circle, Image as ImageIcon } from '@phosphor-icons/react';
import {
  LISTING_EYEBROW,
  LISTING_MEDIA_BADGE,
} from '@/components/public/listing-chrome';

export interface StorefrontListingCardItem {
  id: string;
  href: string;
  title: string;
  status: string;
  statusLabel: string;
  operationType: 'sale' | 'rent' | 'temporary' | null;
  beds: number | null;
  baths: number | null;
  areaFormatted: string | null;
  priceCents: number | null;
  currency: string | null;
  priceFormatted: string | null;
  thumbUrl: string | null;
  thumbSrcSet?: string;
  photoCount: number;
}

export interface StorefrontGridLabels {
  bedsField: string;
  bathsField: string;
  areaField: string;
  operationAll: string;
  operationSale: string;
  operationRent: string;
  operationTemporary: string;
  bedsAny: string;
  beds1Plus: string;
  beds2Plus: string;
  beds3Plus: string;
  sortFeatured: string;
  sortPriceAsc: string;
  sortPriceDesc: string;
  noMatchingListings: string;
  resetFilters: string;
  showingCount: string;
}

type OperationFilter = 'all' | 'sale' | 'rent' | 'temporary';
type BedsFilter = 0 | 1 | 2 | 3;
type SortOrder = 'featured' | 'price-asc' | 'price-desc';

const PILL_BASE =
  'inline-flex min-h-9 items-center rounded-full border px-3.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50';
const PILL_ACTIVE = 'border-sand-300/60 bg-sand-200 text-neutral-950';
const PILL_IDLE =
  'border-white/[0.1] bg-surface-elevated text-neutral-300 hover:border-white/[0.2] hover:text-neutral-100';

function pillClass(active: boolean): string {
  return `${PILL_BASE} ${active ? PILL_ACTIVE : PILL_IDLE}`;
}

export function StorefrontListingsGrid({
  listings,
  labels,
}: {
  listings: StorefrontListingCardItem[];
  labels: StorefrontGridLabels;
}) {
  const [operation, setOperation] = useState<OperationFilter>('all');
  const [minBeds, setMinBeds] = useState<BedsFilter>(0);
  const [sortOrder, setSortOrder] = useState<SortOrder>('featured');

  const distinctOps = useMemo(() => {
    const seen = new Set<'sale' | 'rent' | 'temporary'>();
    for (const item of listings) {
      if (item.operationType) seen.add(item.operationType);
    }
    return Array.from(seen);
  }, [listings]);

  const showFilters = listings.length >= 2;
  const showOperationPills = distinctOps.length > 1;

  const filtered = useMemo(() => {
    const matching = listings.filter((item) => {
      if (operation !== 'all' && item.operationType !== operation) {
        return false;
      }
      if (minBeds > 0 && (item.beds === null || item.beds < minBeds)) {
        return false;
      }
      return true;
    });

    if (sortOrder === 'featured') return matching;

    // Amounts in different currencies are not comparable (an ARS rent is not
    // dearer than a USD sale), so sort by price within each currency.
    const currencies = [...new Set(listings.map((l) => l.currency))];
    return [...matching].sort((a, b) => {
      if (a.priceCents === null && b.priceCents === null) return 0;
      if (a.priceCents === null) return 1;
      if (b.priceCents === null) return -1;
      if (a.currency !== b.currency) {
        return currencies.indexOf(a.currency) - currencies.indexOf(b.currency);
      }
      return sortOrder === 'price-asc'
        ? a.priceCents - b.priceCents
        : b.priceCents - a.priceCents;
    });
  }, [listings, operation, minBeds, sortOrder]);

  const isFiltered =
    operation !== 'all' || minBeds !== 0 || sortOrder !== 'featured';

  const resetAll = () => {
    setOperation('all');
    setMinBeds(0);
    setSortOrder('featured');
  };

  return (
    <div>
      {showFilters && (
        <div
          data-testid="storefront-filters"
          className="mt-5 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            {showOperationPills && (
              <div className="flex flex-wrap items-center gap-1.5" role="group">
                <button
                  type="button"
                  aria-pressed={operation === 'all'}
                  onClick={() => setOperation('all')}
                  className={pillClass(operation === 'all')}
                >
                  {labels.operationAll}
                </button>
                {distinctOps.includes('sale') && (
                  <button
                    type="button"
                    aria-pressed={operation === 'sale'}
                    onClick={() => setOperation('sale')}
                    className={pillClass(operation === 'sale')}
                  >
                    {labels.operationSale}
                  </button>
                )}
                {distinctOps.includes('rent') && (
                  <button
                    type="button"
                    aria-pressed={operation === 'rent'}
                    onClick={() => setOperation('rent')}
                    className={pillClass(operation === 'rent')}
                  >
                    {labels.operationRent}
                  </button>
                )}
                {distinctOps.includes('temporary') && (
                  <button
                    type="button"
                    aria-pressed={operation === 'temporary'}
                    onClick={() => setOperation('temporary')}
                    className={pillClass(operation === 'temporary')}
                  >
                    {labels.operationTemporary}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5" role="group">
              {(
                [
                  [0, labels.bedsAny],
                  [1, labels.beds1Plus],
                  [2, labels.beds2Plus],
                  [3, labels.beds3Plus],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={minBeds === value}
                  onClick={() => setMinBeds(value)}
                  className={pillClass(minBeds === value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="group">
            {(
              [
                ['featured', labels.sortFeatured],
                ['price-asc', labels.sortPriceAsc],
                ['price-desc', labels.sortPriceDesc],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={sortOrder === value}
                onClick={() => setSortOrder(value)}
                className={pillClass(sortOrder === value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {showFilters && isFiltered && (
        <div
          data-testid="storefront-filter-summary"
          className="mt-3 flex items-center gap-3 text-xs text-neutral-400"
        >
          <span>
            {labels.showingCount
              .replace('{shown}', String(filtered.length))
              .replace('{total}', String(listings.length))}
          </span>
          <button
            type="button"
            onClick={resetAll}
            className="font-medium text-sand-200 underline-offset-4 hover:underline"
          >
            {labels.resetFilters}
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        <div
          data-testid="storefront-empty-filtered"
          className="mt-6 rounded-2xl border border-white/[0.08] bg-surface p-6 text-center"
        >
          <p className="text-sm text-neutral-300">{labels.noMatchingListings}</p>
          <button
            type="button"
            onClick={resetAll}
            className="mt-4 inline-flex min-h-10 items-center rounded-full bg-sand-200 px-5 text-xs font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100"
          >
            {labels.resetFilters}
          </button>
        </div>
      ) : (
        <ul className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
          {filtered.map((l) => (
            <li key={l.id} data-testid="storefront-listing-card">
              <Link
                href={l.href}
                className="group flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                <div className="relative h-52 w-full flex-none overflow-hidden bg-surface-elevated">
                  {l.thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={l.thumbUrl}
                      srcSet={l.thumbSrcSet}
                      sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw"
                      alt={l.title}
                      className="h-full w-full object-cover"
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center">
                      <ImageIcon
                        size={36}
                        weight="thin"
                        className="text-neutral-500"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                  <div className="absolute left-3 top-3">
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-sand-300/45 bg-sand-300/10 px-2 py-0.5 text-xs font-medium tracking-normal tabular-nums text-sand-100">
                      <Circle size={8} weight="fill" aria-hidden="true" />
                      {l.statusLabel}
                    </span>
                  </div>
                  {l.photoCount > 1 && (
                    <div className={`absolute bottom-3 right-3 ${LISTING_MEDIA_BADGE}`}>
                      <Camera size={13} aria-hidden="true" />
                      <span>{l.photoCount}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-6">
                  <div className="font-display text-lg font-medium leading-snug tracking-tight text-neutral-50">
                    {l.title}
                  </div>
                  {(l.beds !== null || l.baths !== null || l.areaFormatted !== null) && (
                    <dl className="mt-4 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-3">
                      {l.beds !== null && (
                        <CardStat label={labels.bedsField} value={l.beds} />
                      )}
                      {l.baths !== null && (
                        <CardStat label={labels.bathsField} value={l.baths} />
                      )}
                      {l.areaFormatted !== null && (
                        <CardStat label={labels.areaField} value={l.areaFormatted} />
                      )}
                    </dl>
                  )}
                  {l.priceFormatted !== null && (
                    <div className="mt-auto pt-5 font-display text-xl font-semibold tabular-nums tracking-tight text-sand-200">
                      {l.priceFormatted}
                    </div>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CardStat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="border-l border-white/[0.08] pl-3">
      <dt className={LISTING_EYEBROW}>{label}</dt>
      <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-neutral-100">
        {value}
      </dd>
    </div>
  );
}
