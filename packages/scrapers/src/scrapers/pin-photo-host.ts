// Host-pinning for scraped photo URLs. The argenprop/mercadolibre/properati
// parsers read arbitrary <img src> / JSON image fields off third-party pages,
// so a page could embed a photo URL pointing anywhere (another listing's CDN,
// a tracking pixel, or — combined with the downloader — an internal address).
// zonaprop and bayut already pin their gallery to the source's image CDN with
// host-anchored regexes; this mirrors that for the parse layer, dropping any
// photo whose host is not in the source's known CDN family. The worker's
// safe-fetch SSRF guard is the second line of defence at fetch time.

/** True if `host` equals `domain` or is a subdomain of it (case-insensitive). */
function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/**
 * Keep only photo URLs whose host belongs to one of `allowedDomains`
 * (exact host or a subdomain). Non-http(s) URLs and unparseable URLs are
 * dropped. Order and de-duplication of the input are preserved.
 */
export function pinPhotoHosts(
  urls: string[],
  allowedDomains: readonly string[],
): string[] {
  const out: string[] = [];
  for (const u of urls) {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (allowedDomains.some((d) => hostMatches(parsed.hostname, d))) {
      out.push(u);
    }
  }
  return out;
}

// Source → its image CDN domain family. Subdomains are allowed (mlstatic uses
// http2./resources./mla- prefixes; argenprop/properati use images.).
export const PHOTO_CDN_DOMAINS = {
  argenprop: ['argenprop.com'],
  idealista: ['idealista.com', 'idealista.es'],
  properati: [
    'properati.com',
    'properati.com.ar',
    'properati.com.co',
    'properati.com.pe',
    'properati.com.ec',
    'properati.com.uy',
    'properati.com.pa',
  ],
  propertyfinder: ['propertyfinder.ae'],
  dubizzle: ['dubizzle.com'],
  rightmove: ['rightmove.co.uk'],
  inmuebles24: ['inmuebles24.com', 'naventcdn.com'],
  // BR. Grupo OLX serves VivaReal and ZAP galleries from resizedimgs.* on each
  // brand domain; Imovelweb kept the Navent-style imovelwebcdn host; OLX serves
  // from img.olx.com.br.
  vivareal: ['vivareal.com', 'vivareal.com.br'],
  zapimoveis: ['zapimoveis.com.br'],
  imovelweb: ['imovelweb.com.br', 'imovelwebcdn.com'],
  olximoveis: ['olx.com.br'],
} as const;

// Source → URL substring(s) that mark a REAL listing photo, for sources that
// serve gallery photos and page chrome (logos, banners, fonts) from the SAME
// host. This mirrors each scraper's own photo-extraction rule so the
// context.dev image-proxy fallback selects exactly the gallery the scraper
// would — without this, a same-host banner that context.dev misclassifies as
// "photography" would leak into the listing. Sources whose CDN host is
// dedicated to photos don't need an entry (host-pinning + classification is
// enough).
export const PHOTO_PATH_HINTS: Record<string, readonly string[]> = {
  argenprop: ['/static-content/'],
} as const;
