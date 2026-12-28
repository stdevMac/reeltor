import type { IngestResult, ListingMeta } from '../types';
import { PRICE_ON_REQUEST, type Lang } from '../voiceover-i18n';

const LISTED_PROPERTY: Record<Lang, string> = {
  en: 'Listed property',
  es: 'Propiedad publicada',
  pt: 'Imóvel anunciado',
};

export async function ingestFromUpload(
  r2Keys: string[],
  override?: Partial<ListingMeta>,
  /** Video language: these fallbacks are drawn on screen and narrated. */
  lang: Lang = 'en',
): Promise<IngestResult> {
  const meta: ListingMeta = {
    address: override?.address?.trim() || LISTED_PROPERTY[lang],
    city: override?.city,
    country: override?.country,
    price: override?.price?.trim() || PRICE_ON_REQUEST[lang],
    operationType: override?.operationType,
    currency: override?.currency,
    beds: override?.beds,
    baths: override?.baths,
    sqft: override?.sqft,
    sqm: override?.sqm,
    brokerage: override?.brokerage,
    agentName: override?.agentName,
  };
  return { photos: r2Keys, listingMeta: meta };
}
