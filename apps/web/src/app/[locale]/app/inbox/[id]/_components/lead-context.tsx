import Link from 'next/link';
import { House } from '@phosphor-icons/react/dist/ssr';
import { formatPrice } from '@/lib/format-price';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import { ShareVideoActions } from '@/app/[locale]/app/_components/share-video-actions';
import { APP_EYEBROW } from '@/components/app-chrome';
import type { ListingStatus } from '@reeltor/listings';

// Buyer locale rendered in the agent's own language ("Spanish (Argentina)"
// for an English agent, "Espanhol (Argentina)" for a Brazilian one). Computed
// server-side so no function crosses the RSC boundary.
function friendlyLocale(raw: string, uiLocale: string): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(raw) ?? raw;
  } catch {
    return raw;
  }
}

export interface LeadContextProps {
  locale: string;
  // Listing fields — all null when the conversation has no linked listing
  listingId: string | null;
  listingSlug: string | null;
  listingAddress: string | null;
  listingPriceCents: number | null;
  listingCurrency: string | null;
  listingStatus: string | null;
  thumbnailUrl: string | null;
  // Ready video public slug — null means no ready video yet
  videoPublicSlug: string | null;
  // Buyer
  buyerLabel: string;
  buyerLocale: string | null;
  // For WhatsApp share: digits stripped from JID (null for web: leads)
  buyerPhoneDigits: string | null;
  // Absolute public video URL (pre-built by server so env stays server-only)
  videoPublicUrl: string | null;
  // Pre-built WA share text (address — url)
  waText: string | null;
  labels: {
    listing: string;
    buyer: string;
    noVideoYet: string;
    shareCopy: string;
    shareCopied: string;
    shareWhatsapp: string;
    statusLabels: Record<string, string>;
  };
}

export function LeadContext({
  locale,
  listingId,
  listingSlug,
  listingAddress,
  listingPriceCents,
  listingCurrency,
  listingStatus,
  thumbnailUrl,
  videoPublicSlug,
  buyerLabel,
  buyerLocale,
  buyerPhoneDigits,
  videoPublicUrl,
  waText,
  labels,
}: LeadContextProps) {
  const hasListing = !!listingId;
  const hasVideo = !!videoPublicSlug && !!videoPublicUrl && !!waText;

  return (
    <aside
      aria-label={`${labels.listing} · ${labels.buyer}`}
      className="flex flex-col gap-5"
    >
      {/* ── Listing card ── */}
      <section className="overflow-hidden rounded-[20px] border border-white/[0.07] bg-white/[0.015]">
        <div className="border-b border-white/[0.06] px-4 py-2.5">
          <span className={`${APP_EYEBROW} text-neutral-500`}>
            {labels.listing}
          </span>
        </div>

        {hasListing ? (
          <Link
            href={`/${locale}/app/listings/${listingId}`}
            className="group block transition hover:bg-white/[0.02]"
          >
            {/* Cover thumbnail */}
            <div className="relative aspect-video w-full overflow-hidden bg-white/[0.04]">
              {thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={thumbnailUrl}
                  alt=""
                  className="h-full w-full object-cover transition group-hover:scale-[1.015]"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="flex h-full w-full items-center justify-center text-neutral-600"
                >
                  <House size={28} />
                </div>
              )}
            </div>

            {/* Listing meta */}
            <div className="p-4">
              <div className="line-clamp-2 font-display text-[14.5px] font-medium leading-snug tracking-tight text-neutral-50 group-hover:text-sand-100 transition">
                {listingAddress ?? listingSlug ?? '—'}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {listingStatus && (
                  <StatusBadge
                    status={listingStatus as ListingStatus}
                    label={
                      labels.statusLabels[listingStatus] ?? listingStatus
                    }
                    size="sm"
                  />
                )}
                {listingPriceCents != null && (
                  <span className="font-mono text-[12.5px] text-neutral-300">
                    {formatPrice(listingPriceCents, listingCurrency, locale)}
                  </span>
                )}
              </div>
            </div>
          </Link>
        ) : (
          <div className="flex items-center justify-center px-4 py-10">
            <span className="text-[13px] text-neutral-500">—</span>
          </div>
        )}

        {/* Share row — only when a ready video exists */}
        {hasListing && (
          <div className="border-t border-white/[0.05] px-4 py-3">
            {hasVideo ? (
              <ShareVideoActions
                publicUrl={videoPublicUrl!}
                waText={waText!}
                waPhoneDigits={buyerPhoneDigits ?? undefined}
                labels={{
                  copy: labels.shareCopy,
                  copied: labels.shareCopied,
                  whatsapp: labels.shareWhatsapp,
                }}
                size="sm"
              />
            ) : (
              <Link
                href={`/${locale}/app/listings/${listingId}`}
                className="-my-1 inline-flex min-h-8 items-center font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-500 transition hover:text-neutral-300"
              >
                {labels.noVideoYet}
              </Link>
            )}
          </div>
        )}
      </section>

      {/* ── Buyer block ── */}
      <section className="overflow-hidden rounded-[20px] border border-white/[0.07] bg-white/[0.015]">
        <div className="border-b border-white/[0.06] px-4 py-2.5">
          <span className={`${APP_EYEBROW} text-neutral-500`}>
            {labels.buyer}
          </span>
        </div>
        <div className="px-4 py-4">
          <div className="text-[14px] font-medium text-neutral-50">
            {buyerLabel}
          </div>
          {buyerLocale && (
            <div className="mt-1.5 font-mono text-[10.5px] uppercase tracking-[0.14em] text-neutral-400">
              {friendlyLocale(buyerLocale, locale)}
            </div>
          )}
        </div>
      </section>
    </aside>
  );
}
