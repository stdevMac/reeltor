import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { normalizeListing } from './normalize-listing';
import { labelledFee } from './labelled-fee';
import { pickOwnGallery } from './navent-gallery';
import { operationFromUrl } from './operation-type';
import { readPortalPrice } from './pasted-amounts';
import { extractLdJsonGeo } from './ld-json-geo';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { parseAreaM2 } from './area';
import { urlHostInAllowlist } from './host-allowlist';

const IMOVELWEB_HOSTS = ['imovelweb.com.br'] as const;

/**
 * Imovelweb BR. Navent platform, i.e. the same server-rendered engine as
 * Zonaprop (AR) and Inmuebles24 (MX): `title-location`, `price-value`,
 * `section-description` and an /avisos/<path>/<WxH>/<id> CDN gallery.
 *
 * The differences that matter are all local: Portuguese feature labels,
 * Brazilian number notation (delegated to readPortalPrice) and the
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
  /class="[^"<>]{0,200}(?:title-location|location-address|section-location)[^"<>]{0,200}"[^<>]{0,500}>([^<]+)/i;
const TITLE_FALLBACK = /<h1[^<>]*>([^<]+)<\/h1>/i;
const PRICE_RE = /class="[^"<>]{0,200}price-value[^"<>]{0,200}"[^<>]{0,500}>(?:\s{0,50}<[^<>]{1,500}>){0,5}\s{0,50}([^<]+)/i;
const AREA_TOTAL_RE = /(?<![\d.,])(\d[\d.,]{0,15})\s*m[²2]\s*(?:tot|terreno)/i;
const AREA_USEFUL_RE = /(?<![\d.,])(\d[\d.,]{0,15})\s*m[²2]\s*(?:[úu]tei?s?|priv)/i;
const BEDS_RE = /(?<!\d)(\d+)\s*(?:quartos?|dormit[óo]rios?)/i;
const BATHS_RE = /(?<!\d)(\d+)\s*banheiros?/i;
const VAGAS_RE = /(?<!\d)(\d+)\s*vagas?/i;
const DESCRIPTION_RE = /class="[^"<>]{0,200}section-description[^"<>]{0,200}"[^<>]{0,500}>([^<]+)/i;
const PHOTO_RE =
  /https:\/\/([a-z0-9.-]*imovelwebcdn\.com)\/avisos\/(?:resize\/)?((?:\d+\/)*\d+)\/\d+x\d+\/(\d+)\.(?:jpg|jpeg|png|webp)/gi;

export class ImovelwebScraper implements ListingScraper {
  readonly source = 'imovelweb';

  canHandle(url: string): boolean {
    return urlHostInAllowlist(url, IMOVELWEB_HOSTS);
  }

  /** One 1200x1200 URL per gallery id of this posting, in first-seen order. */
  private static extractPhotos(html: string, url: string): string[] {
    const groups = new Map<string, { host: string; ids: string[]; seen: Set<string> }>();
    for (const [, host, path, id] of html.matchAll(PHOTO_RE)) {
      const group = groups.get(path!) ?? { host: host!, ids: [], seen: new Set<string>() };
      groups.set(path!, group);
      if (!group.seen.has(id!)) group.ids.push(id!);
      group.seen.add(id!);
    }
    const own = pickOwnGallery(html, groups, url);
    return own ? own.group.ids.map((id) => `https://${own.group.host}/avisos/${own.prefix}/1200x1200/${id}.jpg`) : [];
  }

  static parseHtml(html: string, url = ''): NormalizedListing {
    const address =
      strip(html.match(ADDR_RE)?.[1]) ?? strip(html.match(TITLE_FALLBACK)?.[1]);
    const { priceCents, pricePeriod } = readPortalPrice(html.match(PRICE_RE)?.[1]);

    const fees: NonNullable<ScrapedListing['fees']> = [];
    const condo = labelledFee(html, 'condom[íi]nio', 'BRL');
    if (condo) {
      fees.push({ key: 'condominio', ...condo, cadence: 'monthly' });
    }
    const iptu = labelledFee(html, 'IPTU', 'BRL');
    if (iptu) {
      fees.push({ key: 'iptu', ...iptu, cadence: 'annual' });
    }

    const listing: ScrapedListing = {
      source: 'imovelweb',
      title: strip(html.match(TITLE_FALLBACK)?.[1]),
      address: address ?? 'Unknown address',
      operationType: operationFromUrl(url),
      priceCents,
      currency: priceCents != null ? 'BRL' : undefined,
      pricePeriod,
      fees: fees.length > 0 ? fees : undefined,
      beds: asInt(html.match(BEDS_RE)?.[1]),
      baths: asInt(html.match(BATHS_RE)?.[1]),
      parkingSpots: asInt(html.match(VAGAS_RE)?.[1]),
      m2: parseAreaM2(html.match(AREA_TOTAL_RE)?.[1]),
      m2Covered: parseAreaM2(html.match(AREA_USEFUL_RE)?.[1]),
      descriptionLong: strip(html.match(DESCRIPTION_RE)?.[1]),
      photos: pinPhotoHosts(
        ImovelwebScraper.extractPhotos(html, url),
        PHOTO_CDN_DOMAINS.imovelweb,
      ),
    };

    const geo = extractLdJsonGeo(html);
    if (geo) {
      listing.lat = geo.lat;
      listing.lng = geo.lng;
    }
    return normalizeListing(listing);
  }

  async scrape(url: string): Promise<NormalizedListing> {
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
