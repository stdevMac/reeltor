import { ArrowRight, Sparkle } from '@phosphor-icons/react/dist/ssr';
import { getTranslations } from 'next-intl/server';
import type { Locale } from '@reeltor/i18n';
import { getCommercialBannerUrl } from '@/lib/commercial-banner';

/**
 * Env-gated, default-off top announcement banner for hosted public demo
 * instances.
 *
 * Renders `null` (0 HTML bytes, 0 client JS) whenever `COMMERCIAL_BANNER_URL`
 * is unset, so self-hosted deployments and local `--demo` trials never see
 * commercial branding or external links.
 *
 * Intentionally stays in normal document flow (non-sticky) so sticky chrome
 * underneath (`DemoCta`, `MarketingNav`, and `/app` `Sidebar`) sticks cleanly
 * to `top: 0` once the visitor scrolls without overlap or offset jitter.
 */
export async function CommercialTopBanner({
  locale,
  brand,
}: {
  locale: Locale;
  brand: string;
}) {
  const href = getCommercialBannerUrl(locale);
  if (!href) return null;

  const t = await getTranslations({ locale, namespace: 'commercialBanner' });

  return (
    <aside
      data-testid="commercial-top-banner"
      aria-label={t('ariaLabel', { brand })}
      className="relative z-40 w-full border-b border-sand-300/20 bg-[#14110b] text-neutral-200"
    >
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-center gap-x-3 gap-y-1.5 px-4 py-2 text-center text-[12.5px] leading-snug sm:flex-nowrap sm:justify-between sm:px-6 sm:text-left sm:text-[13px]">
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 sm:flex-nowrap sm:justify-start">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sand-300/25 bg-sand-300/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-sand-200">
            <Sparkle size={11} weight="fill" aria-hidden="true" />
            {t('badge')}
          </span>
          <p className="min-w-0 text-neutral-200">{t('message', { brand })}</p>
        </div>

        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="commercial-top-banner-cta"
          className="group inline-flex shrink-0 items-center gap-1.5 rounded-full bg-sand-200 px-3.5 py-1 text-[12px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition hover:bg-sand-100 active:scale-[0.98]"
        >
          <span>{t('cta')}</span>
          <ArrowRight
            size={13}
            weight="bold"
            aria-hidden="true"
            className="transition-transform group-hover:translate-x-0.5"
          />
        </a>
      </div>
    </aside>
  );
}
