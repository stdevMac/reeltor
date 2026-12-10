/** Voiceover languages we pre-render demo videos in (matches ChatLocale). */
export type DemoVideoLang = 'es' | 'en' | 'pt';

/** Web locales the public demo pages ship (matches @reeltor/i18n Locale). */
export type WebLocale = 'es-AR' | 'en' | 'pt-BR';

export const WEB_LOCALES: readonly WebLocale[] = ['es-AR', 'en', 'pt-BR'] as const;

/** Locale-specific marketing copy for a demo listing. Structural facts stay shared. */
export interface DemoListingCopy {
  addressFull: string;
  addressPublicPart: string;
  neighborhood: string;
  descriptionLong: string;
  amenities: string[];
}

export interface DemoListingSeed {
  slug: string;
  status: 'active';
  /**
   * Localized title/address/description for every launch locale. Seed writes
   * the catalogue default locale into the DB; public loaders overlay the
   * request locale at read time so fallback cannot hide missing shipped copy
   * when tests require all three locales.
   */
  copy: Record<WebLocale, DemoListingCopy>;
  priceCents: number;
  currency: string; // 'ARS' | 'USD'
  operationType: 'sale' | 'rent';
  propertyType: 'apartment' | 'house' | 'ph';
  beds: number;
  baths: number;
  m2: number;
  /** R2 keys (uploaded offline). The seeder probes reachability before inserting. */
  photos: string[];
  /**
   * Per-language pre-rendered video R2 keys (uploaded offline). The seeder
   * inserts one ready `videos` row per reachable language, tagged with that
   * language so the demo can serve the buyer's locale. Keys absent from R2 at
   * seed time are skipped (assetExists gate).
   */
  videosByLang?: Partial<Record<DemoVideoLang, string>>;
  /** Rentals set requisitos; sale listings leave undefined. */
  rentalRequirements?: Record<string, unknown>;
  acceptsViewings: boolean;
}

export interface AvailabilityWindowSeed {
  weekday: number; // 0-6 (JS getDay)
  startMinute: number; // minutes from midnight
  endMinute: number;
}

export interface MarketCatalogue {
  market: 'AR' | 'BR' | 'MX' | 'ES' | 'US' | 'UAE' | 'UK';
  /** Web locale for the demo agent profile in this market (seeded into users.locale). */
  webLocale: WebLocale;
  listings: DemoListingSeed[];
  availability: AvailabilityWindowSeed[];
  /** Public-profile fields for the demo agent (rendered on /demo). */
  agent?: {
    bio?: string;
    specialty?: string;
    city?: string;
    licenseNumber?: string;
    areasServed?: string[];
    businessHours?: string;
    instagramHandle?: string;
    tiktokHandle?: string;
    avatarR2Key?: string;
  };
}

/**
 * Resolve listing copy for a request locale. Exact match only when present;
 * falls back to the catalogue default locale. Callers that ship all launch
 * locales should assert every locale is present so this fallback never masks
 * missing copy in production.
 */
export function resolveDemoListingCopy(
  listing: DemoListingSeed,
  locale: string,
  fallbackLocale: WebLocale,
): DemoListingCopy {
  if (locale in listing.copy) {
    return listing.copy[locale as WebLocale];
  }
  // Accept short chat locales (es/en/pt) as well as full web locales.
  const shortMap: Record<string, WebLocale> = {
    es: 'es-AR',
    en: 'en',
    pt: 'pt-BR',
  };
  const mapped = shortMap[locale];
  if (mapped && listing.copy[mapped]) return listing.copy[mapped];
  return listing.copy[fallbackLocale];
}

/** Find a catalogue listing by slug. */
export function findDemoListingSeed(
  catalogue: MarketCatalogue,
  slug: string,
): DemoListingSeed | undefined {
  return catalogue.listings.find((l) => l.slug === slug);
}
