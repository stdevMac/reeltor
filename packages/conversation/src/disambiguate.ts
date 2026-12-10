import { getMessages, type Locale } from '@reeltor/i18n';
import type { ChatLocale } from './detect-locale';

function chatToCatalogLocale(locale: ChatLocale): Locale {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

export interface DisambiguationListing {
  label: string;
}

/**
 * How many roster entries the buyer actually SEES. The roster itself can be up
 * to ACTIVE_ROSTER_LIMIT (25) so a two-digit numeric reply still resolves and a
 * neighborhood name still matches across the whole portfolio, but a 25-line
 * WhatsApp wall reads as spam. Beyond this we show the first page plus a
 * narrowing hint.
 */
export const DISAMBIGUATION_PAGE_SIZE = 8;

const NONE_PATTERNS = [
  /^\s*ningun[ao]s?\b/iu,
  /\bningun[ao]\s+de\s+(estas?|esos?|esas?)\b/iu,
  /^\s*nenhum[ao]?\b/iu,
  /\bnenhum[ao]\s+d(essas?|esses?)\b/iu,
  /^\s*none\b/iu,
  /\bnone\s+of\s+(these|those|them)\b/iu,
  /^\s*otr[ao]s?\s*$/iu,
  /^\s*outr[ao]s?\s*$/iu,
  /^\s*(another|other)\s*(one)?\s*$/iu,
];

/**
 * "None of these" escape hatch. A buyer who wants something outside the shown
 * page must be able to say so: without this the thread dead-ends (we re-ask the
 * same question forever) or, worse, anchors to the wrong property permanently.
 * Pure, deterministic, $0 — mirrors detect-human-intent.ts.
 */
export function isNoneOfTheseReply(text: string): boolean {
  return NONE_PATTERNS.some((re) => re.test(text));
}

/**
 * Pure builder — no DB access. Returns a numbered list of the caller-supplied
 * listings wrapped with a localized intro and outro, ready to send as a
 * WhatsApp message. At most DISAMBIGUATION_PAGE_SIZE entries are rendered; a
 * longer roster gets a narrowing hint instead of extra lines. The final
 * numbered option is always "none of these".
 *
 * The caller is responsible for passing at least two listings; the builder
 * renders whatever it receives (gating lives in the caller).
 * Caller should pass `label = neighborhood ?? addressPublicPart ?? slug`.
 */
export function buildDisambiguation(input: {
  listings: DisambiguationListing[];
  locale: ChatLocale;
}): string {
  const msgs = getMessages(chatToCatalogLocale(input.locale));
  const { intro, outro, more, none } = msgs.ai.disambiguate;

  const shown = input.listings.slice(0, DISAMBIGUATION_PAGE_SIZE);
  const lines = shown.map((l, i) => `${i + 1}. ${l.label.trim()}`);
  // The escape hatch is numbered one past the shown page, NOT one past the full
  // roster, so the number the buyer types always matches what they can see.
  lines.push(`${shown.length + 1}. ${none}`);

  const parts = [intro, ...lines];
  if (input.listings.length > DISAMBIGUATION_PAGE_SIZE) parts.push(more);
  parts.push(outro);

  return parts.join('\n');
}
