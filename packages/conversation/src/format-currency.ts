// Locale-aware money formatting for the LLM listing context. Delegates to the
// shared formatMoney helper from @reeltor/listings so the AI context and the
// web UI share one implementation.
import { formatMoney, rentSuffix } from '@reeltor/listings';

/**
 * Format a listing price for the AI context, e.g. formatListingPrice(28_000_000,
 * 'USD', 'es-AR') → 'USD 280.000'. Delegates to the shared formatMoney helper.
 */
export function formatListingPrice(
  priceCents: number,
  currency: string,
  locale: string,
  operationType?: string | null,
): string {
  return formatMoney(priceCents, currency, locale) + rentSuffix(operationType, locale);
}

// Localized cadence suffixes, keyed by language prefix (es/pt/en). The locale
// arg is a BCP-47 tag (es-AR / pt-BR / en); we match on the language only so a
// future regional variant still resolves. English is the default.
const CADENCE_SUFFIX: Record<string, { monthly: string; annual: string }> = {
  es: { monthly: '/mes', annual: '/año' },
  pt: { monthly: '/mês', annual: '/ano' },
  en: { monthly: '/mo', annual: '/yr' },
};

/**
 * Format a recurring fee line with its own currency and a LOCALIZED cadence
 * suffix, e.g.
 * formatFee(546000, 'ARS', 'monthly', 'es-AR') → 'ARS 5.460/mes'.
 * formatFee(120000, 'BRL', 'annual', 'pt-BR') → 'BRL 1.200/ano'.
 * formatFee(100000, 'USD', 'monthly', 'en')  → 'USD 1.000/mo'.
 */
export function formatFee(
  amountCents: number,
  currency: string,
  cadence: 'monthly' | 'annual',
  locale: string,
): string {
  const lang = locale.toLowerCase().split('-')[0] ?? 'en';
  const suffixes = CADENCE_SUFFIX[lang] ?? CADENCE_SUFFIX.en!;
  const suffix = cadence === 'annual' ? suffixes.annual : suffixes.monthly;
  return `${formatMoney(amountCents, currency, locale)}${suffix}`;
}
