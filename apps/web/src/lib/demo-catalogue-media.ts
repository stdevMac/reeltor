/**
 * Demo showcase media fallbacks.
 *
 * Demo listings are seeded with media keys from CATALOGUE_AR. When the
 * DB loses photo/video rows (partial seed, prune, migration drift), the public
 * /demo surfaces would otherwise render text-only cards with no gallery or
 * video tour — a hard trust break for the flagship product demo.
 *
 * The files ship in public/samples/demo and the storage layer serves them, so
 * these URLs work on every install, whatever storage it uses.
 */
import {
  CATALOGUE_AR,
  findDemoListingSeed,
  type MarketCatalogue,
} from '@reeltor/db';
import { SAMPLE_MEDIA_BASE_URL } from '@/lib/canonical-sample-media';
import type { ChatLocale } from '@reeltor/conversation';

export type DemoCataloguePhoto = {
  id: string;
  r2Key: string;
  caption: string | null;
  roomTag: string | null;
  isAiEnhanced: boolean;
};

export type DemoCatalogueVideo = {
  r2Key: string;
  language: ChatLocale;
};

/** Non-expiring same-origin URL: the app serves catalogue media itself. */
export function demoCataloguePublicUrl(r2Key: string): string {
  return `${SAMPLE_MEDIA_BASE_URL}/${r2Key.split('/').map(encodeURIComponent).join('/')}`;
}

/** Catalogue photo keys for a demo listing slug, or empty when unknown. */
export function demoCataloguePhotos(
  listingSlug: string,
  catalogue: MarketCatalogue = CATALOGUE_AR,
): DemoCataloguePhoto[] {
  const seed = findDemoListingSeed(catalogue, listingSlug);
  if (!seed?.photos?.length) return [];
  return seed.photos.map((r2Key, index) => ({
    id: `demo-catalogue-${listingSlug}-photo-${index + 1}`,
    r2Key,
    caption: null,
    roomTag: null,
    isAiEnhanced: false,
  }));
}

/**
 * Prefer the buyer's chat locale video; fall back to es, then any remaining
 * catalogue language. Returns null when the listing has no video keys.
 */
export function demoCatalogueVideo(
  listingSlug: string,
  lang: ChatLocale,
  catalogue: MarketCatalogue = CATALOGUE_AR,
): DemoCatalogueVideo | null {
  const seed = findDemoListingSeed(catalogue, listingSlug);
  const byLang = seed?.videosByLang;
  if (!byLang) return null;
  const order: ChatLocale[] = [lang, 'es', 'en', 'pt'];
  const seen = new Set<ChatLocale>();
  for (const candidate of order) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const r2Key = byLang[candidate];
    if (r2Key) return { r2Key, language: candidate };
  }
  return null;
}

/** First cover thumb URL for a demo listing card, or null when not in catalogue. */
export function demoCatalogueCoverUrl(
  listingSlug: string,
  catalogue: MarketCatalogue = CATALOGUE_AR,
): string | null {
  const photos = demoCataloguePhotos(listingSlug, catalogue);
  const first = photos[0];
  if (!first) return null;
  return demoCataloguePublicUrl(first.r2Key);
}

/**
 * Public share URLs for the demo showcase. isDemo listings 404 under /u/…, so
 * WhatsApp prefills and JSON-LD must use /demo paths.
 */
export function demoListingShareUrl(
  host: string,
  locale: string,
  listingSlug: string,
): string {
  return `https://${host}/${locale}/demo/${listingSlug}`;
}

export function demoListingCanonicalUrl(host: string, listingSlug: string): string {
  return `https://${host}/demo/${listingSlug}`;
}

export function demoHubShareUrl(host: string): string {
  return `https://${host}/demo`;
}

/**
 * When a request hits /u/{slug} for the seeded demo agent, return the
 * locale-prefixed /demo path to permanentRedirect to. Null for real agents.
 */
export function demoAgentPublicRedirect(
  locale: string,
  slug: string,
  listingSlug?: string,
): string | null {
  // Inline the stable slug so this module does not import @reeltor/listings
  // (keeps the helper free of DB client side-effects in unit tests).
  if (slug !== 'reeltor-demo') return null;
  return listingSlug ? `/${locale}/demo/${listingSlug}` : `/${locale}/demo`;
}
