'use client';

import Link from 'next/link';
import { useDeferredValue, useMemo, useState } from 'react';
import { formatPrice } from '@/lib/format-price';
import { marketingPageHref } from '@/lib/marketing/share';
import { StatusBadge } from '../../../_components/status-badge';
import { CopyLink } from '../../settings/_components/copy-link';

// Status surface is hand-mirrored from packages/listings/src/services.ts
// so we don't need a cross-package import here.
export type ListingStatus = 'draft' | 'active' | 'pending' | 'sold' | 'rented' | 'held';

export interface ListingsListRow {
  id: string;
  slug: string;
  status: ListingStatus;
  addressFull: string;
  addressPublicPart: string | null;
  priceCents: number | null;
  currency: string | null;
  createdAt: string;
  // Track 06 — flags the onboarding seed listing. We render a "Sample"
  // badge and pin these to the bottom of every sort order so real
  // listings always lead the list.
  isSample?: boolean;
  // Latest video for this listing, if any.
  video?: { id: string; status: string } | null;
  // Presigned cover-photo URL, or null when the listing has no photos.
  thumbnailUrl?: string | null;
  // Absolute public URL, or null for non-publishable listings (no live page).
  publicUrl?: string | null;
}

interface Labels {
  statusAll: string;
  searchPlaceholder: string;
  searchLabel: string;
  filterEmpty: string;
  filterClear: string;
  sortLabel: string;
  sortNewest: string;
  sortPriceAsc: string;
  sortPriceDesc: string;
  statuses: Record<ListingStatus, string>;
  sampleBadge?: string;
  samplePreview?: string;
  /** Shown when status !== active so agents know the AI won't answer from it. */
  aiNotReadyBadge?: string;
  filterLabel?: string;
  statusLabel?: string;
  videoReady: string;
  videoGenerating: string;
  videoFailed: string;
  copyLink: string;
  copied: string;
  postCta: string;
  needsVideo: string;
  filterToggle?: string;
  showingCount: string;
}

const ORDERED_STATUSES: ListingStatus[] = [
  'active',
  'pending',
  'draft',
  'held',
  'sold',
  'rented',
];

type SortKey = 'newest' | 'priceAsc' | 'priceDesc';

export function ListingsList({
  rows,
  locale,
  labels,
  hrefPrefix,
}: {
  rows: ListingsListRow[];
  locale: string;
  labels: Labels;
  hrefPrefix: string;
}) {
  const [statusFilter, setStatusFilter] = useState<ListingStatus | 'all'>(
    'all',
  );
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('newest');
  const [missingVideoOnly, setMissingVideoOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const deferredQuery = useDeferredValue(query);

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const matchesQuery = (r: ListingsListRow): boolean => {
      if (!q) return true;
      const hay = [r.addressFull, r.addressPublicPart ?? '', r.slug]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    };
    const sortedRows = [...rows].sort((a, b) => {
      // Track 06 — sample listings always sink to the bottom, regardless
      // of sort key. They're an onboarding fixture, not real inventory,
      // so they must never lead the list.
      if (a.isSample !== b.isSample) return a.isSample ? 1 : -1;
      if (sort === 'newest') {
        // The server already returns rows desc-by-createdAt, but re-sort
        // here so toggling back to "newest" is idempotent.
        return b.createdAt.localeCompare(a.createdAt);
      }
      const av = a.priceCents ?? Number.MAX_SAFE_INTEGER;
      const bv = b.priceCents ?? Number.MAX_SAFE_INTEGER;
      return sort === 'priceAsc' ? av - bv : bv - av;
    });
    return sortedRows.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      // "Missing video" = no video yet, or the latest one isn't ready
      // (still generating, or failed). Both are "needs attention".
      if (missingVideoOnly && (r.isSample || r.video?.status === 'ready')) return false;
      return matchesQuery(r);
    });
  }, [rows, statusFilter, deferredQuery, sort, missingVideoOnly]);

  const isFiltered =
    statusFilter !== 'all' || query.trim().length > 0 || missingVideoOnly;

  return (
    <div className="mt-8">
      {/* Toolbar — three visually distinct zones:
          LEFT  = search + status filter group
          CENTER = "Needs video" toggle (amber affordance, separated by a gap)
          RIGHT  = labelled Sort group */}
      <div className="flex flex-wrap items-center gap-3 border-b border-white/[0.05] pb-4">
        {/* LEFT: search — full-width on mobile so it anchors row 1 alone */}
        <label htmlFor="listings-search" className="sr-only">
          {labels.searchLabel}
        </label>
        <input
          id="listings-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={labels.searchPlaceholder}
          className="w-full min-w-[200px] flex-1 rounded-full border border-white/[0.08] bg-white/[0.02] px-3.5 py-1.5 text-[13px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/40 focus:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas sm:w-auto"
        />

        <button
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((value) => !value)}
          className="inline-flex min-h-[40px] items-center rounded-full border border-white/10 px-3.5 py-1.5 text-[12px] font-medium text-neutral-300 transition hover:border-white/20 hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          {labels.filterToggle ?? labels.filterLabel ?? 'Filters'}
          {isFiltered ? ' · 1+' : ''}
        </button>

        {showFilters && (
          <>

        {/* LEFT: status group — tiny "Status" label anchors the pills so they
            don't read as the same kind of control as the Sort pills.
            On mobile: horizontal scroll rail so the full pill set stays on one
            line without wrapping into a tall stack. */}
        <div className="scroll-fade-r -mx-1 flex max-w-full items-center gap-1.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:overflow-visible sm:px-0">
          <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-[0.18em] text-neutral-500">
            {labels.statusLabel ?? 'Status'}
          </span>
          <div role="group" aria-label={labels.filterLabel ?? 'Filter by status'} className="flex items-center gap-1.5">
            <FilterPill
              active={statusFilter === 'all'}
              onClick={() => setStatusFilter('all')}
            >
              {labels.statusAll}
            </FilterPill>
            {ORDERED_STATUSES.map((s) => (
              <FilterPill
                key={s}
                active={statusFilter === s}
                onClick={() => setStatusFilter(s)}
              >
                {labels.statuses[s]}
              </FilterPill>
            ))}
          </div>
        </div>

        {/* CENTER: "Needs video" toggle — amber affordance, visually distinct
            from both status pills and sort pills via the colour + separator. */}
        <span aria-hidden="true" className="hidden h-4 w-px bg-white/[0.08] sm:block" />
        <button
          type="button"
          aria-pressed={missingVideoOnly}
          onClick={() => setMissingVideoOnly((v) => !v)}
          className={
            'inline-flex min-h-[44px] shrink-0 items-center rounded-full border px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] outline-none transition focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
            (missingVideoOnly
              ? 'border-amber-400/40 bg-amber-400/[0.08] text-amber-300'
              : 'border-white/[0.08] bg-transparent text-neutral-400 hover:border-white/15 hover:text-neutral-200')
          }
        >
          {labels.needsVideo}
        </button>

        {/* RIGHT: Sort group with "Sort:" label so it reads differently from
            the status pills (same pill shape, distinct header).
            On mobile: horizontal scroll rail; ml-auto deferred to sm: so the
            group drops to its own line instead of trying to float right. */}
        <div className="scroll-fade-r -mx-1 flex max-w-full items-center gap-1.5 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:ml-auto sm:overflow-visible sm:px-0">
          <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-[0.18em] text-neutral-500">
            {labels.sortLabel}
          </span>
          <div role="group" aria-label={labels.sortLabel} className="flex items-center gap-1.5">
            <FilterPill
              active={sort === 'newest'}
              onClick={() => setSort('newest')}
            >
              {labels.sortNewest}
            </FilterPill>
            <FilterPill
              active={sort === 'priceAsc'}
              onClick={() => setSort('priceAsc')}
            >
              {labels.sortPriceAsc}
            </FilterPill>
            <FilterPill
              active={sort === 'priceDesc'}
              onClick={() => setSort('priceDesc')}
            >
              {labels.sortPriceDesc}
            </FilterPill>
          </div>
        </div>
          </>
        )}
      </div>

      {/* Result count — only shown when there's inventory to count. */}
      {rows.length > 0 && (
        <p className="mt-2 font-mono text-[10.5px] uppercase tracking-[0.14em] text-neutral-500">
          {labels.showingCount
            .replace('__SHOWN__', String(filtered.length))
            .replace('__TOTAL__', String(rows.length))}
        </p>
      )}

      {filtered.length === 0 ? (
        <div className="py-12 text-center">
          <p className="text-[14px] text-neutral-400">{labels.filterEmpty}</p>
          {isFiltered && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setQuery('');
                setMissingVideoOnly(false);
              }}
              className="mt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-sand-300 underline-offset-4 hover:underline"
            >
              {labels.filterClear}
            </button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-white/[0.05]">
          {filtered.map((listing) => (
            <li key={listing.id} className="flex items-center gap-2">
              <Link
                href={`${hrefPrefix}/${listing.id}`}
                className="-mx-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-4 transition hover:bg-white/[0.015]"
              >
                <Thumbnail url={listing.thumbnailUrl ?? null} />
                <div className="flex min-w-0 flex-1 flex-col gap-2 sm:grid sm:grid-cols-[1fr_auto_auto_auto] sm:items-center sm:gap-6">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[15.5px] text-neutral-100">
                      <span className="truncate">
                        {listing.addressPublicPart ?? listing.addressFull}
                      </span>
                      {listing.isSample && (
                        <span className="inline-flex shrink-0 items-center rounded-full border surface-info px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em]">
                          {labels.sampleBadge ?? labels.samplePreview ?? '·'}
                        </span>
                      )}
                      {!listing.isSample &&
                        listing.status !== 'active' &&
                        labels.aiNotReadyBadge && (
                          <span
                            className="inline-flex shrink-0 items-center rounded-full border border-amber-400/30 bg-amber-500/[0.08] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-amber-200"
                            title={labels.aiNotReadyBadge}
                          >
                            {labels.aiNotReadyBadge}
                          </span>
                        )}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11.5px] uppercase tracking-[0.14em] text-neutral-400">
                      {listing.slug}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:contents">
                    <StatusBadge
                      status={listing.status}
                      label={labels.statuses[listing.status]}
                    />
                    <span className="flex items-center gap-1.5">
                      {listing.isSample ? (
                        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-sand-200">
                          {labels.samplePreview ?? labels.sampleBadge ?? '·'}
                        </span>
                      ) : listing.video ? (
                        listing.video.status === 'ready' ? (
                          <>
                            <span className="h-2 w-2 rounded-full bg-emerald-400" />
                            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-emerald-400">
                              {labels.videoReady}
                            </span>
                          </>
                        ) : listing.video.status === 'failed' ? (
                          <>
                            <span className="h-2 w-2 rounded-full bg-red-400" />
                            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-red-400">
                              {labels.videoFailed}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-amber-400">
                              {labels.videoGenerating}
                            </span>
                          </>
                        )
                      ) : (
                        <>
                          <span
                            aria-hidden="true"
                            className="text-[12px] text-neutral-500"
                          >
                            —
                          </span>
                          <span className="sr-only">
                            {labels.needsVideo}
                          </span>
                        </>
                      )}
                    </span>
                    <span className="ml-auto whitespace-nowrap font-mono text-[13px] text-neutral-300 sm:ml-0">
                      {formatPrice(listing.priceCents, listing.currency, locale)}
                    </span>
                  </div>
                </div>
              </Link>
              {listing.publicUrl && (
                <CopyLink
                  value={listing.publicUrl}
                  copyLabel={labels.copyLink}
                  copiedLabel={labels.copied}
                  ariaLabel={`${labels.copyLink}: ${
                    listing.addressPublicPart ?? listing.addressFull
                  }`}
                />
              )}
              {listing.thumbnailUrl && !listing.isSample && (
                <Link
                  href={marketingPageHref(locale, {
                    listingId: listing.id,
                    template: 'just_listed',
                  })}
                  className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-sand-200/30 px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.14em] text-sand-100 transition hover:border-sand-200/50 hover:bg-sand-200/10"
                >
                  {labels.postCta}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Decorative: the row's <Link> already carries the address as its accessible
// name, so the thumbnail adds no information for assistive tech. The <img> is
// alt="" and the placeholder is aria-hidden. On a load error (e.g. a presigned
// URL that expired while the tab stayed open) we fall back to the placeholder.
function Thumbnail({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <div
        aria-hidden="true"
        data-testid="listing-thumbnail-placeholder"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.02] text-neutral-500"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="m21 15-5-5L5 21" />
        </svg>
      </div>
    );
  }
  return (
    // presigned R2 URL, not a static asset; next/image remote config
    // isn't worth it for a 44px thumbnail that's already cheap to fetch.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      data-testid="listing-thumbnail-image"
      loading="lazy"
      width={44}
      height={44}
      onError={() => setFailed(true)}
      className="h-11 w-11 shrink-0 rounded-lg border border-white/[0.06] object-cover"
    />
  );
}

function FilterPill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={
        'inline-flex min-h-[44px] shrink-0 items-center rounded-full border px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.16em] outline-none transition focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
        (active
          ? 'border-sand-300/40 bg-sand-300/[0.08] text-sand-100'
          : 'border-white/[0.08] bg-transparent text-neutral-400 hover:border-white/15 hover:text-neutral-200')
      }
    >
      {children}
    </button>
  );
}
