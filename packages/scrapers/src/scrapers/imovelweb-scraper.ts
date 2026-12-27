import type { ListingScraper, ScrapedListing } from './types';
import { extractLdJsonGeo } from './ld-json-geo';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { parseAreaM2 } from './area';
import { parseBrlAmountCents } from './br-format';
import { urlHostInAllowlist } from './host-allowlist';

const IMOVELWEB_HOSTS = ['imovelweb.com.br'] as const;

/**
 * Imovelweb BR. Navent platform, i.e. the same server-rendered engine as
 * Zonaprop (AR) and Inmuebles24 (MX): `title-location`, `price-value`,
 * `section-description` and an /avisos/<path>/<WxH>/<id> CDN gallery.
 *
 * The differences that matter are all local: Portuguese feature labels,
 * Brazilian number notation (delegated to parseBrlAmountCents) and the
 * condominio / iptu fee pair the BR market profile already defines.
 */
function strip(s: string | undefined): string | undefined {
  return s ? s.replace(/\s+/g, ' ').trim() : undefined;
}

function asInt(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const ADDR_RE =
  /class="[^"]*(?:title-location|location-address|section-location)[^"]*"[^>]*>([^<]+)/i;
const TITLE_FALLBACK = /<h1[^>]*>([^<]+)<\/h1>/i;
const PRICE_RE = /class="[^"]*price-value[^"]*"[^>]*>(?:\s*<[^>]+>)*\s*([^<]+)/i;
const AREA_TOTAL_RE = /(\d+(?:[.,]\d+)?)\s*m[²2]\s*(?:tot|terreno)/i;
const AREA_USEFUL_RE = /(\d+(?:[.,]\d+)?)\s*m[²2]\s*(?:[úu]tei?s?|priv)/i;
const BEDS_RE = /(\d+)\s*(?:quartos?|dormit[óo]rios?)/i;
const BATHS_RE = /(\d+)\s*banheiros?/i;
const VAGAS_RE = /(\d+)\s*vagas?/i;
const CONDO_RE = /[Cc]ondom[íi]nio[^\d]{0,12}([\d.,]+)/;
const IPTU_RE = /IPTU[^\d]{0,12}([\d.,]+)/;
const DESCRIPTION_RE = /class="[^"]*section-description[^"]*"[^>]*>([^<]+)/i;
const PHOTO_RE =
  /https:\/\/([a-z0-9.-]*imovelwebcdn\.com)\/avisos\/(?:resize\/)?((?:\d+\/)+)\d+x\d+\/(\d+)\.(?:jpg|jpeg|png|webp)/gi;

export class ImovelwebScraper implements ListingScraper {
  readonly source = 'imovelweb';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, IMOVELWEB_HOSTS);
  }

  /** Navent puts the operation in the URL slug; the price block does not carry it. */
  static operationFromUrl(url: string): ScrapedListing['operationType'] {
    if (/alugu?el|locacao|loca[çc][ãa]o/i.test(url)) return 'rent';
    if (/venda|comprar/i.test(url)) return 'sale';
    return undefined;
  }

  /** One 1200x1200 URL per gallery id, in first-seen order. */
  private static extractPhotos(html: string): string[] {
    const byId = new Map<string, string>();
    for (const m of html.matchAll(PHOTO_RE)) {
      const [, host, path, id] = m;
      if (!host || !path || !id) continue;
      if (!byId.has(id)) {
        byId.set(id, `https://${host}/avisos/${path}1200x1200/${id}.jpg`);
      }
    }
    return [...byId.values()];
  }

  static parseHtml(html: string, url = ''): ScrapedListing {
    const address =
      strip(html.match(ADDR_RE)?.[1]) ?? strip(html.match(TITLE_FALLBACK)?.[1]);
    const priceCents = parseBrlAmountCents(html.match(PRICE_RE)?.[1]);

    const fees: NonNullable<ScrapedListing['fees']> = [];
    const condo = parseBrlAmountCents(html.match(CONDO_RE)?.[1]);
    if (condo != null) {
      fees.push({ key: 'condominio', amountCents: condo, currency: 'BRL', cadence: 'monthly' });
    }
    const iptu = parseBrlAmountCents(html.match(IPTU_RE)?.[1]);
    if (iptu != null) {
      fees.push({ key: 'iptu', amountCents: iptu, currency: 'BRL', cadence: 'annual' });
    }

    const listing: ScrapedListing = {
      source: 'imovelweb',
      title: strip(html.match(TITLE_FALLBACK)?.[1]),
      address: address ?? 'Unknown address',
      operationType: ImovelwebScraper.operationFromUrl(url),
      priceCents,
      currency: priceCents != null ? 'BRL' : undefined,
      fees: fees.length > 0 ? fees : undefined,
      beds: asInt(html.match(BEDS_RE)?.[1]),
      baths: asInt(html.match(BATHS_RE)?.[1]),
      parkingSpots: asInt(html.match(VAGAS_RE)?.[1]),
      m2: parseAreaM2(html.match(AREA_TOTAL_RE)?.[1]),
      m2Covered: parseAreaM2(html.match(AREA_USEFUL_RE)?.[1]),
      descriptionLong: strip(html.match(DESCRIPTION_RE)?.[1]),
      photos: pinPhotoHosts(
        ImovelwebScraper.extractPhotos(html),
        PHOTO_CDN_DOMAINS.imovelweb,
      ),
    };

    const geo = extractLdJsonGeo(html);
    if (geo) {
      listing.lat = geo.lat;
      listing.lng = geo.lng;
    }
    return listing;
  }

  async scrape(url: string): Promise<ScrapedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'BR',
      languages: ['pt-BR', 'pt'],
    });
    return usableListingOrThrow(
      html,
      (h) => ImovelwebScraper.parseHtml(h, url),
      'imovelweb',
    );
  }
}
