import type { getTranslations } from 'next-intl/server';
import { env } from '@/env';
import { buildWaHref } from '@/app/[locale]/app/_components/share-text';
import type { DemoCtaConfig } from '@/components/public/demo-cta';

type DemoTranslator = Awaited<ReturnType<typeof getTranslations>>;

/**
 * Build the demo banner config from the `demo` i18n namespace. Shared by the
 * /demo hub and per-listing detail pages so both render an identical bar.
 *
 * The WhatsApp deep link points at the configured display number
 * (WA_META_DISPLAY_PHONE_NUMBER); when that env is unset the bar simply omits
 * the WhatsApp action.
 */
const LISTING_TAG_RE = /\[#[^\]]+\]/u;

/** The prefill carries a `[#<listing-slug>]` routing tag the WhatsApp runner
 *  uses to open the conversation on that listing. The catalogue copy ships with
 *  the flagship slug; a detail page must swap in its own so a buyer tapping
 *  "Try on WhatsApp" from the Recoleta listing is not answered about Palermo. */
export function demoPrefillForListing(prefill: string, listingSlug: string | null): string {
  if (!listingSlug) return prefill;
  const tag = `[#${listingSlug}]`;
  return LISTING_TAG_RE.test(prefill)
    ? prefill.replace(LISTING_TAG_RE, tag)
    : `${prefill} ${tag}`;
}

export function buildDemoCtaConfig(
  locale: string,
  t: DemoTranslator,
  listingSlug: string | null = null,
): DemoCtaConfig {
  const demoDigits = (env.WA_META_DISPLAY_PHONE_NUMBER ?? '').replace(/\D/g, '');
  const rotating = t.raw('rotating');
  const rotatingMessages =
    Array.isArray(rotating) && rotating.length > 0 && rotating.every((m) => typeof m === 'string')
      ? (rotating as string[])
      : [t('bannerTitle')];
  return {
    rotatingMessages,
    getYourOwnLabel: t('getYourOwn'),
    getYourOwnHref: `/${locale}/sign-up?intent=golive&via=demo-web`,
    tryWhatsAppLabel: t('tryWhatsAppCta'),
    tryWhatsAppHref: demoDigits
      ? buildWaHref({
          phoneDigits: demoDigits,
          text: demoPrefillForListing(t('tryWhatsAppPrefill'), listingSlug),
        })
      : null,
    bookDemoLabel: t('bookGuidedDemo'),
    bookDemoHref: env.DEMO_CALL_BOOKING_URL ?? null,
    listingHrefBase: `/${locale}/demo`,
  };
}
