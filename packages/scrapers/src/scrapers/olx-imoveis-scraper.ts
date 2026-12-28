import type { ListingScraper, NormalizedListing, ScrapedListing } from './types';
import { normalizeListing } from './normalize-listing';
import { firstAreaM2 } from './area';
import { operationFromUrl } from './operation-type';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from './pin-photo-host';
import { fetchUnlockedHtml } from './web-unlocker';
import { usableListingOrThrow } from './challenge';
import { extractNextData, findNodeByShape, str } from './next-data';
import { parseBrlAmountCents } from './br-format';
import { urlHostInAllowlist } from './host-allowlist';

const OLX_IMOVEIS_HOSTS = ['olx.com.br'] as const;

/**
 * OLX Imoveis BR.
 *
 * OLX does not type its listing fields: the ad node carries a flat
 * `properties: [{ name, value }]` array, so everything is a key lookup. The
 * node is located by that array plus `images` and `subject`, which no other
 * object on the page carries together.
 */
const RE_TYPE: Array<[RegExp, ScrapedListing['propertyType']]> = [
  [/apartamento|kitnet|flat|cobertura/i, 'apartment'],
  [/casa|sobrado|sitio|ch[áa]cara/i, 'house'],
  [/terreno|lote/i, 'land'],
  [/(?:sala|conjunto)\s*comercial|escrit[óo]rio/i, 'office'],
  [/galp[ãa]o|dep[óo]sito/i, 'warehouse'],
  [/loja|ponto|com[ée]rcio|comercial/i, 'commercial'],
];

function prop(
  props: Array<Record<string, unknown>>,
  name: string,
): string | undefined {
  for (const p of props) {
    if (String(p.name ?? '').toLowerCase() === name) return str(p.value);
  }
  return undefined;
}

function asInt(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(s.replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export class OlxImoveisScraper implements ListingScraper {
  readonly source = 'olximoveis';

  canHandle(url: string): boolean {
    // Regional subdomains (rj., sp., …) are the norm; olx.pt / olx.com.ar are
    // different marketplaces and must not resolve here.
    return urlHostInAllowlist(url, OLX_IMOVEIS_HOSTS);
  }

  static parseHtml(html: string, url = ''): NormalizedListing {
    const empty: ScrapedListing = {
      source: 'olximoveis',
      address: 'Unknown address',
      photos: [],
    };
    const data = extractNextData(html);
    if (!data) return normalizeListing(empty);

    const ad = findNodeByShape(
      data,
      (o) =>
        Array.isArray(o.properties) && Array.isArray(o.images) && typeof o.subject === 'string',
    );
    if (!ad) return normalizeListing(empty);

    const props = (ad.properties as Array<Record<string, unknown>>) ?? [];
    const priceCents = parseBrlAmountCents(str(ad.price));

    const fees: NonNullable<ScrapedListing['fees']> = [];
    const condo = parseBrlAmountCents(prop(props, 'condominio'));
    if (condo != null) {
      fees.push({ key: 'condominio', amountCents: condo, currency: 'BRL', cadence: 'monthly' });
    }
    const iptu = parseBrlAmountCents(prop(props, 'iptu'));
    if (iptu != null) {
      fees.push({ key: 'iptu', amountCents: iptu, currency: 'BRL', cadence: 'annual' });
    }

    const loc = (ad.location ?? undefined) as Record<string, unknown> | undefined;
    const addressParts = [
      str(loc?.neighbourhood),
      str(loc?.municipality),
      str(loc?.uf),
    ].filter((p): p is string => !!p);

    const typeLabel = prop(props, 're_type') ?? '';
    const propertyType = RE_TYPE.find(([re]) => re.test(typeLabel))?.[1];

    const operationType = operationFromUrl(url);

    const rawPhotos = (ad.images as Array<Record<string, unknown>>)
      .map((i) => str(i?.original) ?? str(i?.url))
      .filter((u): u is string => !!u);

    return normalizeListing({
      source: 'olximoveis',
      title: str(ad.subject),
      address: addressParts.length > 0 ? addressParts.join(', ') : 'Unknown address',
      neighborhood: str(loc?.neighbourhood),
      propertyType,
      operationType,
      priceCents,
      currency: priceCents != null ? 'BRL' : undefined,
      fees: fees.length > 0 ? fees : undefined,
      beds: asInt(prop(props, 'rooms')),
      baths: asInt(prop(props, 'bathrooms')),
      parkingSpots: asInt(prop(props, 'garage_spaces')),
      m2: firstAreaM2(prop(props, 'size')),
      descriptionLong: str(ad.body),
      photos: pinPhotoHosts(rawPhotos, PHOTO_CDN_DOMAINS.olximoveis),
    });
  }

  async scrape(url: string): Promise<NormalizedListing> {
    const html = await fetchUnlockedHtml(url, {
      country: 'BR',
      languages: ['pt-BR', 'pt'],
    });
    return usableListingOrThrow(
      html,
      (h) => OlxImoveisScraper.parseHtml(h, url),
      'olximoveis',
    );
  }
}
