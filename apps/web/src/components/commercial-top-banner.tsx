import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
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
      className="relative z-40 w-full border-b border-white/[0.08] bg-surface text-neutral-200"
    >
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-center gap-x-3 gap-y-2 px-4 py-2 text-center text-xs leading-snug sm:flex-nowrap sm:justify-between sm:px-6 sm:text-left sm:text-sm">
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 sm:flex-nowrap sm:justify-start">
          <span className="inline-flex shrink-0 items-center rounded-md border border-sand-300/25 bg-sand-300/10 px-2 py-0.5 text-xs font-medium text-sand-200">
            {t('badge')}
          </span>
          <p className="min-w-0 text-neutral-200">{t('message', { brand })}</p>
        </div>

        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="commercial-top-banner-cta"
          className="group inline-flex shrink-0 items-center gap-2 rounded-lg bg-sand-200 px-3 py-1.5 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100"
        >
          <span>{t('cta')}</span>
          <ArrowRight
            size={13}
            weight="bold"
            aria-hidden="true"
            className="transition-transform duration-150 ease-out group-hover:translate-x-0.5"
          />
        </a>
      </div>
    </aside>
  );
}
