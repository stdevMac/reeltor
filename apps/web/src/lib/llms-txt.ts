import { formatAreaUnit } from '@/lib/format-area';
import { MARKET_CODES, MARKET_PROFILES } from '@reeltor/listings';
import { locales, type Locale } from '@reeltor/i18n';
import {
  SUPPORTED_IMPORT_PORTALS_DISPLAY,
  SUPPORTED_IMPORT_PORTAL_LABELS,
} from '@/lib/supported-portals';
import type { PublicCatalogAgent, PublicCatalogListing } from '@/lib/public-catalog';

export interface LlmsTxtOptions {
  /** Absolute origin, no trailing slash. Always passed in, never read here. */
  baseUrl: string;
  /** Runtime white-label brokerage or product name. */
  brand?: string;
  /** Published real estate agents on this instance. */
  agents?: PublicCatalogAgent[];
  /** Active published listings on this instance. */
  listings?: PublicCatalogListing[];
  /** Whether public AI/MCP/catalog endpoints are enabled on this instance. */
  publicAiDiscovery?: boolean;
}

const CORPUS_LOCALE: Locale = 'en';

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/$/, '');
}

/** Strip typographic en/em dashes so downstream plain-text parsers stay clean. */
function cleanText(value: string): string {
  return value.replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
}

function marketLine(): string {
  return MARKET_CODES.map((code) => {
    const profile = MARKET_PROFILES[code];
    return `${code} (${profile.defaultCurrency}, ${profile.areaUnit === 'm2' ? 'm2' : 'sqft'})`;
  }).join(' · ');
}

function formatPriceShort(listing: PublicCatalogListing): string {
  if (listing.price === null) return 'Price on request';
  const suffix = listing.operationType === 'rent' ? '/mo' : '';
  return `${listing.currency} ${listing.price.toLocaleString('en-US')}${suffix}`;
}

function formatListingSummaryLine(listing: PublicCatalogListing): string {
  const details = [
    listing.operationType ? listing.operationType.toUpperCase() : null,
    formatPriceShort(listing),
    listing.beds !== null ? `${listing.beds} bed` : null,
    listing.baths !== null ? `${listing.baths} bath` : null,
    listing.m2 !== null
      ? formatAreaUnit(listing.m2, listing.areaUnit, 'en')
      : null,
    listing.neighborhood || listing.city,
  ]
    .filter(Boolean)
    .join(', ');
  const mdLink = listing.markdownUrl ? ` ([Markdown](${listing.markdownUrl}))` : '';
  return `- [${cleanText(listing.title)}](${listing.canonicalUrl}): ${cleanText(details)}${mdLink}`;
}

export function buildLlmsTxt({
  baseUrl,
  brand = 'Realtor',
  agents = [],
  listings = [],
  publicAiDiscovery = true,
}: LlmsTxtOptions): string {
  const base = trimBase(baseUrl);
  const safeBrand = cleanText(brand) || 'Realtor';

  const cities = Array.from(
    new Set(
      [
        ...agents.map((a) => a.city),
        ...listings.map((l) => l.city),
        ...listings.map((l) => l.neighborhood),
      ]
        .filter((v): v is string => Boolean(v && v.trim()))
        .map(cleanText),
    ),
  ).slice(0, 12);

  const summary =
    listings.length > 0 || agents.length > 0
      ? `> ${safeBrand} is a self-hosted real estate storefront and property platform` +
        (cities.length > 0 ? ` serving ${cities.join(', ')}` : '') +
        `. Browse ${listings.length} active published listing${listings.length === 1 ? '' : 's'} across ${agents.length || 1} agent${agents.length === 1 ? '' : 's'}, chat directly on listing pages, or schedule property viewings online.`
      : `> ${safeBrand} is an open-source, self-hosted real estate platform for independent agents and brokerages. It publishes fast agent storefronts, renders listing videos, answers buyer enquiries via built-in 2-way Web Chat, Telegram, or WhatsApp in English, Spanish, and Portuguese, and books conflict-free viewings.`;

  const sections: string[] = [
    `# ${safeBrand}`,
    '',
    summary,
  ];

  if (agents.length > 0) {
    sections.push(
      '',
      '## Agents',
      ...agents.slice(0, 20).map((a) => {
        const meta = [
          a.specialty ? cleanText(a.specialty) : null,
          a.city ? cleanText(a.city) : null,
          `${a.activeListingCount} active listing${a.activeListingCount === 1 ? '' : 's'}`,
        ]
          .filter(Boolean)
          .join(', ');
        return `- [${cleanText(a.displayName)}](${a.profileUrl}): ${meta}`;
      }),
    );
  }

  if (listings.length > 0) {
    sections.push(
      '',
      '## Active Listings',
      ...listings.slice(0, 25).map(formatListingSummaryLine),
    );
  }

  sections.push(
    '',
    '## Storefront and AI Interfaces',
    `- [Storefront Home](${base}/${CORPUS_LOCALE}): Public real estate storefront and directory`,
    `- [Full Corpus for Assistants](${base}/llms-full.txt): Complete inventory details and platform reference`,
    `- [XML Sitemap](${base}/sitemap.xml): Canonical localized URLs`,
    `- [RSS Feed](${base}/feed.xml): Latest active listings in RSS 2.0`,
    `- [JSON Feed](${base}/feed.json): Latest active listings in JSON Feed 1.1`,
    ...(publicAiDiscovery
      ? [
          `- [Public Listings API](${base}/api/public/listings): Filterable read-only JSON property catalog`,
          `- [OpenAPI 3.1 Specification](${base}/api/public/openapi.json): Machine-readable API schema`,
          `- [MCP Discovery Card](${base}/.well-known/mcp.json): Public read-only Model Context Protocol server at ${base}/api/mcp`,
          `- [A2A Agent Card](${base}/.well-known/agent-card.json): Agent-to-agent brokerage discovery metadata`,
        ]
      : []),
    '',
    '## Markets and Languages',
    `- Markets: ${MARKET_CODES.join(', ')}`,
    `- Languages: ${locales.join(', ')}`,
    `- Localized homes: ${locales.map((l) => `${base}/${l}`).join(' · ')}`,
    '',
    '## Help and Legal',
    `- [Help Centre](${base}/${CORPUS_LOCALE}/help)`,
    `- [Terms](${base}/${CORPUS_LOCALE}/terms)`,
    `- [Privacy](${base}/${CORPUS_LOCALE}/privacy)`,
  );

  return `${sections.join('\n')}\n`;
}

export function buildLlmsFullTxt(options: LlmsTxtOptions): string {
  const {
    baseUrl,
    brand = 'Realtor',
    agents = [],
    listings = [],
  } = options;
  const base = trimBase(baseUrl);
  const safeBrand = cleanText(brand) || 'Realtor';

  const marketSection = MARKET_CODES.map((code) => {
    const p = MARKET_PROFILES[code];
    const fees =
      p.fees.length > 0
        ? p.fees.map((f) => `${f.key} (${f.cadence})`).join(', ')
        : 'none modelled';
    return `- ${code}: default currency ${p.defaultCurrency}, prices accepted in ${p.priceCurrencies.join('/')}, area in ${p.areaUnit === 'm2' ? 'm2' : 'sqft'}, recurring fees: ${fees}`;
  }).join('\n');

  const agentDetails =
    agents.length > 0
      ? [
          '## Agent Directory',
          ...agents.map((a) => {
            const parts = [
              `### ${cleanText(a.displayName)}`,
              `- Profile URL: ${a.profileUrl}`,
              ...(a.specialty ? [`- Specialty: ${cleanText(a.specialty)}`] : []),
              ...(a.city ? [`- City: ${cleanText(a.city)}`] : []),
              ...(a.areasServed.length > 0
                ? [`- Areas Served: ${a.areasServed.map(cleanText).join(', ')}`]
                : []),
              ...(a.languages.length > 0
                ? [`- Languages: ${a.languages.join(', ')}`]
                : []),
              ...(a.licenseNumber
                ? [`- License: ${cleanText(a.licenseNumber)}`]
                : []),
              `- Active Listings: ${a.activeListingCount}`,
              ...(a.bio ? [`- Bio: ${cleanText(a.bio)}`] : []),
            ];
            return parts.join('\n');
          }),
          '',
        ].join('\n\n')
      : '';

  const listingDetails =
    listings.length > 0
      ? [
          '## Detailed Active Listings Catalog',
          ...listings.slice(0, 100).map((l) => {
            const lines = [
              `### ${cleanText(l.title)}`,
              `- URL: ${l.canonicalUrl}`,
              ...(l.markdownUrl ? [`- Markdown: ${l.markdownUrl}`] : []),
              ...(l.bookingUrl ? [`- Book Viewing: ${l.bookingUrl}`] : []),
              `- Agent: ${cleanText(l.agent.displayName)} (${l.agent.profileUrl})`,
              `- Operation: ${l.operationType ?? 'unspecified'} | Type: ${l.propertyType ?? 'unspecified'} | Status: ${l.status}`,
              `- Price: ${formatPriceShort(l)}`,
              ...(l.beds !== null || l.baths !== null || l.m2 !== null
                ? [
                    `- Specs: ${[
                      l.beds !== null ? `${l.beds} bedrooms` : null,
                      l.baths !== null ? `${l.baths} bathrooms` : null,
                      l.m2 !== null
                        ? formatAreaUnit(l.m2, l.areaUnit, 'en')
                        : null,
                      l.parkingSpots ? `${l.parkingSpots} parking` : null,
                    ]
                      .filter(Boolean)
                      .join(', ')}`,
                  ]
                : []),
              ...(l.neighborhood || l.city || l.addressPublicPart
                ? [
                    `- Location: ${[l.addressPublicPart, l.neighborhood, l.city]
                      .filter(Boolean)
                      .map((v) => cleanText(v!))
                      .join(', ')}`,
                  ]
                : []),
              ...(l.amenities.length > 0
                ? [`- Amenities: ${l.amenities.map(cleanText).join(', ')}`]
                : []),
              ...(l.description
                ? [`- Summary: ${cleanText(l.description).slice(0, 400)}`]
                : []),
            ];
            return lines.join('\n');
          }),
          '',
        ].join('\n\n')
      : '';

  return `${buildLlmsTxt(options)}
---

# ${safeBrand}, full corpus

${agentDetails}${listingDetails}## Platform Capabilities
1. Agents publish listings manually, by pasting text, or by importing from property URLs:
   ${SUPPORTED_IMPORT_PORTALS_DISPLAY}.
2. Buyers browse fast localized storefronts, inspect photo galleries and 3-aspect listing videos, and ask questions via built-in 2-way Web Chat, Telegram, or WhatsApp.
3. Optional AI assistants grounded in the agent's live inventory answer questions in the buyer's language and escalate nuanced requests directly to the agent.
4. Property viewings are proposed and booked conflict-free against live agent availability windows with .ics and optional Google Calendar sync.
5. Published inventory is syndicated via XML/JSON portal feeds, RSS 2.0, JSON Feed 1.1, OpenAPI 3.1, and a public read-only MCP endpoint.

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
