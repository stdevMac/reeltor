import { MARKET_CODES, MARKET_PROFILES } from '@reeltor/listings';
import { locales, type Locale } from '@reeltor/i18n';
import {
  SUPPORTED_IMPORT_PORTALS_DISPLAY,
  SUPPORTED_IMPORT_PORTAL_LABELS,
} from '@/lib/supported-portals';

export interface LlmsTxtOptions {
  /** Absolute origin, no trailing slash. Always passed in, never read here. */
  baseUrl: string;
}

const CORPUS_LOCALE: Locale = 'en';

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/$/, '');
}

function marketLine(): string {
  return MARKET_CODES.map((code) => {
    const profile = MARKET_PROFILES[code];
    return `${code} (${profile.defaultCurrency}, ${profile.areaUnit === 'm2' ? 'm2' : 'sqft'})`;
  }).join(' · ');
}

export function buildLlmsTxt({ baseUrl }: LlmsTxtOptions): string {
  const base = trimBase(baseUrl);
  return `# Realtor

> Realtor is an open-source, self-hosted AI WhatsApp assistant and AI
> listing-video generator for real estate agents and brokerages. It answers
> buyer enquiries 24/7 in Spanish, Portuguese and English, books viewings, and
> turns listing photos into video.

## Product
- [What Realtor does](${base}/${CORPUS_LOCALE}): AI WhatsApp assistant plus listing-video pipeline
- [Full corpus for assistants](${base}/llms-full.txt)

## Markets and languages
- Markets: ${MARKET_CODES.join(', ')}
- Languages: ${locales.join(', ')}
- Localized homes: ${locales.map((l) => `${base}/${l}`).join(' · ')}

## Legal
- [Terms](${base}/${CORPUS_LOCALE}/terms)
- [Privacy](${base}/${CORPUS_LOCALE}/privacy)
`;
}

export function buildLlmsFullTxt({ baseUrl }: LlmsTxtOptions): string {
  const base = trimBase(baseUrl);

  const marketSection = MARKET_CODES.map((code) => {
    const p = MARKET_PROFILES[code];
    const fees =
      p.fees.length > 0
        ? p.fees.map((f) => `${f.key} (${f.cadence})`).join(', ')
        : 'none modelled';
    return `- ${code}: default currency ${p.defaultCurrency}, prices accepted in ${p.priceCurrencies.join('/')}, area in ${p.areaUnit === 'm2' ? 'm2' : 'sqft'}, recurring fees: ${fees}`;
  }).join('\n');

  return `${buildLlmsTxt({ baseUrl })}
---

# Realtor, full corpus

## What the product actually does
1. The agent connects a WhatsApp number.
2. Listings arrive by portal link, by CSV or by hand. The importer reads:
   ${SUPPORTED_IMPORT_PORTALS_DISPLAY}.
3. Buyer messages are answered by an AI grounded in that agent's own listings,
   in the buyer's language.
4. Ambiguous moments escalate to the agent's personal WhatsApp as plain
   language, and the agent replies there to steer the conversation.
5. Viewings are proposed and booked against the agent's availability.
6. Listing photos are turned into a short video with voiceover.

## Markets
${marketLine()}

${marketSection}

## Languages
${locales.map((l) => `- ${l}: ${base}/${l}`).join('\n')}

## Supported listing portals
${SUPPORTED_IMPORT_PORTAL_LABELS.map((label) => `- ${label}`).join('\n')}

## Legal
- Terms: ${base}/${CORPUS_LOCALE}/terms
- Privacy: ${base}/${CORPUS_LOCALE}/privacy
`;
}
