/**
 * Documented anti-bot posture per inbound source.
 *
 * Data, not prose, so three consumers stay in sync: the ANTI-BOT section of
 * ADDING-A-PORTAL.md, support answering "why did this paste fail", and the UI
 * that can warn an agent before a known-flaky portal burns an import from the
 * per-cycle cap. `posture.test.ts` fails the build if a scraper is added to the
 * registry without an entry here.
 */
export type ScrapeReliability = 'high' | 'medium' | 'low' | 'unknown';

export interface ScraperPosture {
  /** ISO-3166 alpha-2 passed to the unlocker's geo-located proxy. */
  country: string;
  /** Accept-Language chain passed to the unlocker. */
  languages: string[];
  /** The defence we actually observe on the detail page. */
  defence: string;
  /** How the parser reads the page once unlocked. */
  extraction: 'ld+json' | 'embedded-json' | 'regex-html' | 'mixed';
  reliability: ScrapeReliability;
  /** What the agent should do when this source fails. */
  operatorNote: string;
}

export const SCRAPER_POSTURE: Record<string, ScraperPosture> = {
  zonaprop: {
    country: 'AR', languages: ['es-AR', 'es'],
    defence: 'DataDome plus Cloudflare interstitial on repeat hits',
    extraction: 'mixed', reliability: 'medium',
    operatorNote: 'Retry once after a minute; the cascade usually clears it on the browser rung.',
  },
  argenprop: {
    country: 'AR', languages: ['es-AR', 'es'],
    defence: 'Cloudflare managed challenge, light',
    extraction: 'regex-html', reliability: 'medium',
    operatorNote: 'Photos live on a static-content path; a challenge page yields zero photos rather than an error.',
  },
  properati: {
    country: 'AR', languages: ['es-AR', 'es'],
    defence: 'none observed',
    extraction: 'regex-html', reliability: 'high',
    operatorNote: 'Most reliable AR source; prefer it when an agent has the same unit on several portals.',
  },
  inmuebles24: {
    country: 'MX', languages: ['es-MX', 'es'],
    defence: 'DataDome (Navent platform, same as Zonaprop)',
    extraction: 'mixed', reliability: 'medium',
    operatorNote: 'Shares Zonaprop behaviour; the same retry advice applies.',
  },
  idealista: {
    country: 'ES', languages: ['es-ES', 'es'],
    defence: 'aggressive rate limiting per IP',
    extraction: 'embedded-json', reliability: 'low',
    operatorNote: 'Bulk import against idealista will throttle; import in small batches.',
  },
  bayut: {
    country: 'AE', languages: ['en-AE', 'en'],
    defence: 'none observed, direct HTTP via web-unlocker cascade',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'Safe for bulk import.',
  },
  propertyfinder: {
    country: 'AE', languages: ['en-AE', 'en'],
    defence: 'none observed',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'Safe for bulk import.',
  },
  dubizzle: {
    country: 'AE', languages: ['en-AE', 'en'],
    defence: 'none observed',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'Safe for bulk import.',
  },
  rightmove: {
    country: 'GB', languages: ['en-GB', 'en'],
    defence: 'none observed on detail pages',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'PAGE_MODEL parsing is index-chained and brittle to redesigns; the DOM fallback covers it.',
  },
  vivareal: {
    country: 'BR', languages: ['pt-BR', 'pt'],
    defence: 'none observed on detail pages',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'Same engine as ZAP; if one brand fails the other usually has the same unit.',
  },
  zapimoveis: {
    country: 'BR', languages: ['pt-BR', 'pt'],
    defence: 'none observed on detail pages',
    extraction: 'embedded-json', reliability: 'high',
    operatorNote: 'Same engine as VivaReal; the shape-driven finder survives their frequent redesigns.',
  },
  imovelweb: {
    country: 'BR', languages: ['pt-BR', 'pt'],
    defence: 'DataDome (Navent platform, same as Zonaprop)',
    extraction: 'regex-html', reliability: 'medium',
    operatorNote: 'Shares Zonaprop behaviour; retry once after a minute before trying the same unit on VivaReal.',
  },
  olximoveis: {
    country: 'BR', languages: ['pt-BR', 'pt'],
    defence: 'bot scoring on repeat hits from one IP',
    extraction: 'embedded-json', reliability: 'medium',
    operatorNote: 'Import OLX links one at a time; a burst gets the account-level interstitial rather than an error page.',
  },
};

const UNKNOWN_POSTURE: ScraperPosture = {
  country: 'US', languages: ['en'],
  defence: 'undocumented',
  extraction: 'regex-html', reliability: 'unknown',
  operatorNote: 'No posture recorded for this source yet.',
};

export function postureFor(source: string): ScraperPosture {
  return SCRAPER_POSTURE[source] ?? UNKNOWN_POSTURE;
}
