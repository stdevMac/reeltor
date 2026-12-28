/**
 * Expand an agency / broker PROFILE page into the listing detail URLs it links
 * to, so an inmobiliaria can import its whole shop window in one paste.
 *
 * Two rules keep this market-agnostic:
 *
 *  1. Which portals we can read at all is decided by ScraperRegistry, not here.
 *     `ScraperRegistry.profileListingUrls` injects `resolveSource`, so a URL is
 *     only kept when the inbound registry already has a scraper for it. Adding
 *     a portal to the inbound registry plus one row below is the whole job, and
 *     an unsupported portal produces `null` (a clean "we do not read that portal
 *     yet"), never a market-specific error.
 *  2. Every entry below is keyed by the scraper `source`, and the crawler list
 *     spans AE, AR, GB and ES on purpose. No country is privileged; Argentina is
 *     simply one of the populated rows.
 *
 * Why a per-source path pattern is unavoidable: every ListingScraper.canHandle
 * is HOST-only, so the registry alone would happily accept the portal's nav
 * bar and its search pages. `listingPath` is the second gate that keeps only
 * detail pages.
 *
 * Host gate (H3d): path-only matching is intentional here; ScraperRegistry
 * resolveProfile ALSO requires ScraperRegistry.resolve(url)?.source ===
 * crawler.source so a profile path on an attacker host never bulk-imports.
 *
 * This module is pure: no network, no DOM, no DB. The worker fetches the HTML.
 */

export interface ProfileCrawler {
  /** Must equal the `source` of the ListingScraper that reads this portal. */
  readonly source: string;
  /** True when `url` is an agency/broker profile page on that portal. */
  canHandle(url: string): boolean;
  /** True when `url` is a listing DETAIL page on that portal. */
  isListingUrl(url: string): boolean;
  /**
   * Hard ceiling on URLs harvested from one profile page. Every URL kept here
   * becomes a scrape job with real COGS. The per-cycle cap is re-checked again
   * at fan-out, but bounding the list here keeps a hostile or enormous page
   * from ever reaching the database.
   */
  readonly maxUrls: number;
}

interface ProfileCrawlerConfig {
  source: string;
  /** Path shape of the agency profile page. */
  profilePath: RegExp;
  /** Path shape of a listing detail page. */
  listingPath: RegExp;
  maxUrls?: number;
}

const DEFAULT_MAX_URLS = 200;

const CONFIGS: ProfileCrawlerConfig[] = [
  // AE
  {
    source: 'bayut',
    profilePath: /^\/(?:[a-z]{2}\/)?brokers?\/[^/]+/i,
    listingPath: /^\/(?:[a-z]{2}\/)?property\//i,
  },
  {
    source: 'propertyfinder',
    profilePath: /^\/(?:[a-z]{2}\/)?broker\/[^/]+/i,
    listingPath: /^\/(?:[a-z]{2}\/)?(?:property|plp)\//i,
  },
  // AR
  {
    source: 'zonaprop',
    profilePath: /^\/inmobiliarias?\/[^/]+/i,
    listingPath: /-\d{5,}\.html$/i,
  },
  // GB
  {
    source: 'rightmove',
    profilePath: /^\/estate-agents\/agent\//i,
    listingPath: /^\/properties\/\d+/i,
  },
  // ES. idealista rate-limits hard per IP (SCRAPER_POSTURE.idealista from
  // Task 4 marks it low reliability), so its ceiling is deliberately lower.
  {
    source: 'idealista',
    profilePath: /^\/pro\/[^/]+/i,
    listingPath: /^\/inmueble\/\d+/i,
    maxUrls: 60,
  },
];

function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

function toCrawler(cfg: ProfileCrawlerConfig): ProfileCrawler {
  return {
    source: cfg.source,
    maxUrls: cfg.maxUrls ?? DEFAULT_MAX_URLS,
    canHandle(url) {
      const p = pathOf(url);
      return p !== null && cfg.profilePath.test(p);
    },
    isListingUrl(url) {
      const p = pathOf(url);
      return p !== null && cfg.listingPath.test(p);
    },
  };
}

export const PROFILE_CRAWLERS: readonly ProfileCrawler[] =
  CONFIGS.map(toCrawler);

/**
 * Canonical listing-URL form used for dedupe everywhere: the crawler, the
 * bulk fan-out and the single-URL web route. Throws on an unparseable URL,
 * matching the behaviour the web caller has always had.
 */
export function normalizeListingUrl(rawUrl: string): string {
  const u = new URL(rawUrl.trim());
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.replace(/(?<!\/)\/+$/, '');
  }
  return u.toString();
}

const HREF_RE = /<a\b[^<>]*?\bhref\s*=\s*["']([^"']+)["']/gi;

export interface ExtractProfileListingUrlsInput {
  crawler: ProfileCrawler;
  html: string;
  profileUrl: string;
  /** Injected by ScraperRegistry: the authority on which portals we read. */
  resolveSource: (url: string) => string | null;
}

export function extractProfileListingUrls(
  input: ExtractProfileListingUrlsInput,
): string[] {
  let base: URL;
  try {
    base = new URL(input.profileUrl);
  } catch {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  // matchAll (not a stateful lastIndex loop) so the shared regex literal is
  // never mutated across calls.
  for (const match of input.html.matchAll(HREF_RE)) {
    if (out.length >= input.crawler.maxUrls) break;
    const raw = (match[1] ?? '').trim().replace(/&amp;/gi, '&');
    if (!raw || raw.startsWith('#') || seen.has(raw)) continue;
    seen.add(raw);
    if (/^(?:javascript|mailto|tel|data):/i.test(raw)) continue;
    let abs: string;
    try {
      abs = normalizeListingUrl(new URL(raw, base).toString());
    } catch {
      continue;
    }
    // Same portal as the profile, per the inbound registry.
    if (input.resolveSource(abs) !== input.crawler.source) continue;
    if (!input.crawler.isListingUrl(abs)) continue;
    if (out.includes(abs)) continue;
    out.push(abs);
  }
  return out;
}
