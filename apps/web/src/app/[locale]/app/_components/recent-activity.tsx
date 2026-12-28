import { listingLabel } from '@/lib/listing-label';
import Link from 'next/link';
import { ArrowRight, House } from '@phosphor-icons/react/dist/ssr';
import type { Listing } from '@reeltor/db';
import { publicListingTitle, type ListingStatus } from '@reeltor/listings';
import { formatBuyerLabel, timeAgo } from '@/lib/lead-temperature';
import { formatPrice } from '@/lib/format-price';
import type { ActivityConversation } from '@/lib/dashboard';
import { StatusBadge } from '../../_components/status-badge';

function initials(label: string): string {
  const parts = label.replace(/[^\p{L}\p{N}\s+]/gu, ' ').trim().split(/\s+/);
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '';
  const out = (first + second).toUpperCase();
  return out || '#';
}

export function SectionHeader({
  title,
  href,
  linkLabel,
}: {
  title: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-display text-lg font-semibold tracking-tight text-neutral-50">
        {title}
      </h2>
      <Link
        href={href}
        className="group inline-flex min-h-8 items-center gap-1 rounded-md px-1 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        {linkLabel}
        <ArrowRight
          size={12}
          weight="bold"
          aria-hidden="true"
          className="transition-transform duration-150 ease-out group-hover:translate-x-0.5"
        />
      </Link>
    </div>
  );
}

export function RecentConversations({
  locale,
  conversations,
  whatsappPaired,
  publicProfileUrl,
  labels,
}: {
  locale: string;
  conversations: ActivityConversation[];
  whatsappPaired: boolean;
  publicProfileUrl: string | null;
  labels: {
    title: string;
    viewAll: string;
    emptyTitle: string;
    emptyBody: string;
    emptyCtaWhatsapp: string;
    emptyCtaListing: string;
    emptyCtaShare: string;
    webBuyer: string;
    waBuyer: string;
    awaiting: string;
    /** Null when no assistant answers buyers. */
    aiHandling: string | null;
    idle: string;
  };
}) {
  return (
    <section aria-label={labels.title}>
      <SectionHeader
        title={labels.title}
        href={`/${locale}/app/inbox`}
        linkLabel={labels.viewAll}
      />
      {conversations.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-white/[0.08] bg-surface px-5 py-6">
          <p className="text-sm font-medium text-neutral-100">{labels.emptyTitle}</p>
          <p className="mt-1.5 text-sm text-neutral-400">{labels.emptyBody}</p>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
            {!whatsappPaired ? (
              <Link
                href={`/${locale}/app/whatsapp`}
                className="inline-flex text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
              >
                {labels.emptyCtaWhatsapp}
              </Link>
            ) : publicProfileUrl ? (
              <Link
                href={publicProfileUrl}
                className="inline-flex text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
              >
                {labels.emptyCtaShare}
              </Link>
            ) : null}
            <Link
              href={`/${locale}/app/listings/new`}
              className="inline-flex text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
            >
              {labels.emptyCtaListing}
            </Link>
          </div>
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
          {conversations.map((c) => {
            const buyer = formatBuyerLabel({
              buyerJid: c.buyerJid,
              buyerName: c.buyerName,
              webFallback: labels.webBuyer,
              waFallback: labels.waBuyer,
            });
            const ago = timeAgo(c.lastMessageAt, locale);
            return (
              <li key={c.id}>
                <Link
                  href={`/${locale}/app/inbox/${c.id}`}
                  className="group flex items-start gap-3.5 px-4 py-3.5 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sand-300/40 md:px-5"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                      c.awaitingReply
                        ? 'bg-sand-300/15 text-sand-100'
                        : 'bg-surface-elevated text-neutral-300'
                    }`}
                  >
                    {initials(buyer)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-3">
                      <span className="truncate text-sm font-medium text-neutral-50 transition-colors duration-150 ease-out group-hover:text-sand-100">
                        {buyer}
                      </span>
                      {ago && (
                        <span className="shrink-0 text-xs tabular-nums text-neutral-400">
                          {ago}
                        </span>
                      )}
                    </span>
                    {c.listingTitle && (
                      <span className="mt-0.5 block truncate text-xs text-neutral-400">
                        {c.listingTitle}
                      </span>
                    )}
                    <span className="mt-1.5 flex items-center gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${
                          c.awaitingReply
                            ? 'border-sand-300/30 bg-sand-300/10 text-sand-100'
                            : 'border-emerald-400/25 bg-emerald-400/[0.08] text-emerald-100'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            c.awaitingReply ? 'bg-sand-300' : 'bg-emerald-300'
                          }`}
                        />
                        {c.awaitingReply
                          ? labels.awaiting
                          : c.automatic && labels.aiHandling
                            ? labels.aiHandling
                            : labels.idle}
                      </span>
                      {c.lastMessagePreview && (
                        <span className="line-clamp-1 min-w-0 text-xs text-neutral-300">
                          {c.lastMessagePreview}
                        </span>
                      )}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function RecentListings({
  locale,
  listings,
  coverUrls,
  statusLabel,
  labels,
}: {
  locale: string;
  listings: Listing[];
  coverUrls: Record<string, string>;
  statusLabel: (status: string) => string;
  labels: { title: string; viewAll: string; empty: string; newListing: string };
}) {
  return (
    <section aria-label={labels.title}>
      <SectionHeader
        title={labels.title}
        href={`/${locale}/app/listings`}
        linkLabel={labels.viewAll}
      />
      {listings.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-white/[0.08] bg-surface px-5 py-6">
          <p className="text-sm text-neutral-400">{labels.empty}</p>
          <Link
            href={`/${locale}/app/listings/new`}
            className="mt-3 inline-flex text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
          >
            {labels.newListing}
          </Link>
        </div>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {listings.map((l) => {
            const cover = coverUrls[l.id];
            const place = [l.neighborhood, l.addressPublicPart].filter(Boolean).join(' · ');
            const price = formatPrice(l.priceCents, l.currency, locale);
            return (
              <li key={l.id}>
                <Link
                  href={`/${locale}/app/listings/${l.id}`}
                  className="group flex items-center gap-3.5 rounded-2xl border border-white/[0.08] bg-surface p-2.5 pr-4 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  <span className="relative h-14 w-16 shrink-0 overflow-hidden rounded-xl bg-surface-elevated">
                    {cover ? (
                      // eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL, no next/image loader.
                      <img
                        src={cover}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-neutral-400">
                        <House size={18} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-neutral-50 transition-colors duration-150 ease-out group-hover:text-sand-100">
                      {listingLabel(l) ?? publicListingTitle(l, locale)}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2 text-xs text-neutral-400">
                      {price !== '—' && (
                        <span className="shrink-0 font-medium tabular-nums text-neutral-200">
                          {price}
                        </span>
                      )}
                      {place && <span className="truncate">{place}</span>}
                    </span>
                  </span>
                  <StatusBadge
                    status={l.status as ListingStatus}
                    label={statusLabel(l.status)}
                    className="shrink-0"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
