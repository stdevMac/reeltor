import type { ListingScraper } from './types';
import { ZonapropScraper } from './zonaprop-scraper';
import { BayutScraper } from './bayut-scraper';
import { ArgenpropScraper } from './argenprop-scraper';
import { IdealistaScraper } from './idealista-scraper';
import { Inmuebles24Scraper } from './inmuebles24-scraper';
import { ProperatiScraper } from './properati-scraper';
import { PropertyfinderScraper } from './propertyfinder-scraper';
import { DubizzleScraper } from './dubizzle-scraper';
import { RightmoveScraper } from './rightmove-scraper';
import { GrupoOlxScraper } from './grupo-olx-scraper';
import { ImovelwebScraper } from './imovelweb-scraper';
import { OlxImoveisScraper } from './olx-imoveis-scraper';
import { GenericJsonLdScraper } from './generic-jsonld';
import {
  PROFILE_CRAWLERS,
  extractProfileListingUrls,
  type ProfileCrawler,
} from './profile-crawler';

const SCRAPERS: ListingScraper[] = [
  new ZonapropScraper(),
  new BayutScraper(),
  new ArgenpropScraper(),
  new IdealistaScraper(),
  new Inmuebles24Scraper(),
  new ProperatiScraper(),
  new PropertyfinderScraper(),
  new DubizzleScraper(),
  new RightmoveScraper(),
  new GrupoOlxScraper('vivareal'),
  new GrupoOlxScraper('zapimoveis'),
  new ImovelwebScraper(),
  new OlxImoveisScraper(),
];

const GENERIC_FALLBACK_SCRAPER = new GenericJsonLdScraper();

export class ScraperRegistry {
  static resolve(
    url: string,
    opts?: { allowGenericFallback?: boolean },
  ): ListingScraper | null {
    for (const scraper of SCRAPERS) {
      if (scraper.canHandle(url)) return scraper;
    }
    if (opts?.allowGenericFallback && GENERIC_FALLBACK_SCRAPER.canHandle(url)) {
      return GENERIC_FALLBACK_SCRAPER;
    }
    return null;
  }

  /**
   * Resolve a dedicated portal scraper when the host matches a known portal,
   * otherwise fall back to `GenericJsonLdScraper` (Schema.org JSON-LD +
   * OpenGraph) for any valid HTTP(S) real-estate URL.
   */
  static resolveWithFallback(url: string): ListingScraper | null {
    return ScraperRegistry.resolve(url, { allowGenericFallback: true });
  }

  static fallbackScraper(): GenericJsonLdScraper {
    return GENERIC_FALLBACK_SCRAPER;
  }

  static supportedSources(): string[] {
    return SCRAPERS.map((s) => s.source);
  }

  /**
   * Agency/broker profile page to crawler. `null` means "we do not read that
   * portal yet" and is the ONLY unsupported state the UI has to render, for
   * every market alike. A listing detail URL also returns null: it is not a
   * profile page, and the single-URL importer already handles it.
   */
  static resolveProfile(url: string): ProfileCrawler | null {
    for (const crawler of PROFILE_CRAWLERS) {
      if (!crawler.canHandle(url)) continue;
      // A crawler is only usable if the inbound registry can scrape the
      // listings it finds. This is what makes bulk import inherit the
      // supported-portal list instead of maintaining a second one.
      if (!SCRAPERS.some((s) => s.source === crawler.source)) continue;
      // H3d: path-only canHandle accepted any host (e.g. evil.com/inmobiliarias/x
      // as zonaprop). Require the host to resolve to the same portal source.
      if (ScraperRegistry.resolve(url)?.source !== crawler.source) continue;
      return crawler;
    }
    return null;
  }

  /** Profile HTML to same-portal listing detail URLs, deduped and normalized. */
  static profileListingUrls(
    crawler: ProfileCrawler,
    html: string,
    profileUrl: string,
  ): string[] {
    return extractProfileListingUrls({
      crawler,
      html,
      profileUrl,
      resolveSource: (u) => ScraperRegistry.resolve(u)?.source ?? null,
    });
  }
}
