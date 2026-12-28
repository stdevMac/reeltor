import { listingLabel } from '@/lib/listing-label';
import { publicFacts } from '@/lib/public-facts';
import { publicListingTitle } from '@reeltor/listings/public-title';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowLeft, House } from '@phosphor-icons/react/dist/ssr';
import {
  getStoredMatchListingsForLead,
  rankListingsForLead,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { isUuid } from '@/lib/uuid';
import { getLead } from '@/lib/leads';
import { formatPrice } from '@/lib/format-price';
import { formatBuyerLabel, formatBuyerPhone } from '@/lib/lead-temperature';
import { ShareVideoActions } from '@/app/[locale]/app/_components/share-video-actions';
import { buildWhatsAppShareText } from '@/app/[locale]/app/_components/share-text';
import { env } from '@/env';
import { APP_BADGE } from '@/components/app-chrome';
import { scoreBand } from '../../_components/score-band';

const FACTOR_KEYS = ['budget', 'beds', 'baths', 'neighborhood'] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'leads' });
  return { title: t('matches.title') };
}

export default async function LeadMatchesPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  if (!isUuid(id)) notFound();
  const t = await getTranslations({ locale, namespace: 'leads' });
  const tShare = await getTranslations({ locale, namespace: 'share' });
  const user = await ensureUser();
  const lead = await getLead(user.id, id);
  if (!lead) notFound();

  let matches = await getStoredMatchListingsForLead(user.id, lead.id, 50);
  if (matches.length === 0) {
    await rankListingsForLead(user.id, lead, { limit: 50, persist: true });
    matches = await getStoredMatchListingsForLead(user.id, lead.id, 50);
  }
  const matchesWithThumbs = await Promise.all(
    matches.map(async (m) => ({
      ...m,
      thumbnailUrl: m.thumbnailR2Key
        ? await publicDownload(m.thumbnailR2Key, 3600).catch(() => null)
        : null,
    })),
  );

  const buyerPhone = formatBuyerPhone(lead.buyerJid);
  const buyerLabel = formatBuyerLabel({
    buyerJid: lead.buyerJid,
    buyerName: lead.buyerName,
    webFallback: t('webBuyerLabel'),
    waFallback: t('waBuyerLabel'),
  });
  const waPhoneDigits = buyerPhone?.replace(/\D/g, '');

  return (
    <section className="mx-auto max-w-[960px]">
      <Link
        href={`/${locale}/app/leads/${id}`}
        className="-my-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        <ArrowLeft size={14} weight="bold" aria-hidden="true" />
        <span>{buyerLabel}</span>
      </Link>

      <header className="mt-6 border-b border-white/[0.08] pb-7">
        <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
          {t('matches.title')}
        </h1>
        <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-neutral-400 tabular-nums">
          {t('matches.subtitle', { count: matchesWithThumbs.length })}
        </p>
      </header>

      {matchesWithThumbs.length === 0 ? (
        <p className="mt-12 text-sm text-neutral-400">
          {t('detail.matchesEmpty')}
        </p>
      ) : (
        <ul className="mt-10 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          {matchesWithThumbs.map((m) => {
            const label = listingLabel(m) ?? m.slug;
            const publicUrl = m.videoSlug
              ? `${env.APP_URL}/${locale}/v/${m.videoSlug}`
              : null;
            const waText = publicUrl
              ? buildWhatsAppShareText({
                  address: publicListingTitle(publicFacts(m), locale),
                  url: publicUrl,
                })
              : '';
            return (
            <li key={m.listingId} className="group py-4 transition-colors duration-150 ease-out hover:bg-surface-hover/40">
              <div className="grid grid-cols-[88px_1fr_auto] items-center gap-3 sm:grid-cols-[120px_1fr_auto] sm:gap-5">
                <Link
                  href={`/${locale}/app/listings/${m.listingId}`}
                  className="relative aspect-[4/3] block w-full overflow-hidden rounded-lg bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  {m.thumbnailUrl ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={m.thumbnailUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-neutral-400">
                      <House size={24} aria-hidden="true" />
                    </div>
                  )}
                </Link>
                <Link
                  href={`/${locale}/app/listings/${m.listingId}`}
                  className="group min-w-0 rounded transition-opacity duration-150 ease-out hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  <div className="line-clamp-1 font-display text-base font-medium tracking-tight text-neutral-50">
                    {label}
                  </div>
                  <div className="mt-1 font-mono text-xs tabular-nums text-neutral-300">
                    {formatPrice(m.priceCents, m.currency, locale)}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {FACTOR_KEYS.map((k) => {
                      const v = m.breakdown[k];
                      if (v <= 0) return null;
                      return (
                        <span
                          key={k}
                          className={`${APP_BADGE} tabular-nums text-neutral-300`}
                        >
                          {t(`matches.factor.${k}` as 'matches.factor.budget')} +{v}
                        </span>
                      );
                    })}
                  </div>
                </Link>
                <div className="flex flex-col items-end gap-2">
                  <div className="rounded-md border border-white/[0.14] bg-surface-elevated px-2.5 py-1 font-mono text-xs font-medium tabular-nums text-neutral-100">
                    {m.score}/100 · {t(`matches.scoreBand.${scoreBand(m.score)}` as 'matches.scoreBand.strong')}
                  </div>
                  {publicUrl ? (
                    <ShareVideoActions
                      publicUrl={publicUrl}
                      waText={waText}
                      waPhoneDigits={waPhoneDigits}
                      labels={{
                        copy: tShare('copy'),
                        copied: tShare('copied'),
                        whatsapp: tShare('whatsapp'),
                      }}
                      size="sm"
                    />
                  ) : (
                    <Link
                      href={`/${locale}/app/listings/${m.listingId}`}
                      className="rounded text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                    >
                      {t('noVideoYet')}
                    </Link>
                  )}
                </div>
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
