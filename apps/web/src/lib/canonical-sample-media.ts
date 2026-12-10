/** Immutable, production-backed media used by every guided sample surface. */
export const CANONICAL_SAMPLE_SLUG = 'demo-palermo-soho-loft' as const;

const CANONICAL_SAMPLE_PREFIX = `seed/demo/ar/${CANONICAL_SAMPLE_SLUG}` as const;

export const CANONICAL_SAMPLE_PHOTO_KEYS = [
  `${CANONICAL_SAMPLE_PREFIX}/photo-1.jpg`,
  `${CANONICAL_SAMPLE_PREFIX}/photo-2.jpg`,
  `${CANONICAL_SAMPLE_PREFIX}/photo-3.jpg`,
  `${CANONICAL_SAMPLE_PREFIX}/photo-4.jpg`,
  `${CANONICAL_SAMPLE_PREFIX}/photo-5.jpg`,
] as const;

export const CANONICAL_SAMPLE_VIDEO_KEYS = {
  es: `${CANONICAL_SAMPLE_PREFIX}/es.mp4`,
  en: `${CANONICAL_SAMPLE_PREFIX}/en.mp4`,
  pt: `${CANONICAL_SAMPLE_PREFIX}/pt.mp4`,
} as const;

export type CanonicalSampleLocale = keyof typeof CANONICAL_SAMPLE_VIDEO_KEYS;
export type CanonicalSampleMediaKey =
  | (typeof CANONICAL_SAMPLE_PHOTO_KEYS)[number]
  | (typeof CANONICAL_SAMPLE_VIDEO_KEYS)[CanonicalSampleLocale];

export const DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL = '/api/media';

export const CANONICAL_SAMPLE_LOCALE_MAP = {
  'es-AR': 'es',
  en: 'en',
  'pt-BR': 'pt',
} as const satisfies Record<string, CanonicalSampleLocale>;

export interface CanonicalSampleCopy {
  market: 'AR';
  addressFull: string;
  addressPublicPart: string;
  neighborhood: 'Palermo Soho';
  priceCents: 2_450_000_000;
  currency: 'ARS';
  beds: 2;
  baths: 1;
  m2: 68;
  amenities: readonly string[];
  descriptionLong: string;
}

export const CANONICAL_SAMPLE_COPY_BY_LOCALE: Record<CanonicalSampleLocale, CanonicalSampleCopy> = {
  es: {
    market: 'AR',
    addressFull: 'Honduras 4800, Palermo Soho, CABA',
    addressPublicPart: 'Palermo Soho, CABA',
    neighborhood: 'Palermo Soho',
    priceCents: 2_450_000_000,
    currency: 'ARS',
    beds: 2,
    baths: 1,
    m2: 68,
    amenities: ['Balcón', 'Cocina integrada', 'Pet friendly'],
    descriptionLong:
      'Loft luminoso en el corazón de Palermo Soho, a pasos de Plaza Serrano. Ideal para parejas o inversión. Cocina integrada, balcón con vista abierta.',
  },
  en: {
    market: 'AR',
    addressFull: 'Honduras 4800, Palermo Soho, Buenos Aires',
    addressPublicPart: 'Palermo Soho, Buenos Aires',
    neighborhood: 'Palermo Soho',
    priceCents: 2_450_000_000,
    currency: 'ARS',
    beds: 2,
    baths: 1,
    m2: 68,
    amenities: ['Balcony', 'Open kitchen', 'Pet friendly'],
    descriptionLong:
      'Bright loft in the heart of Palermo Soho, steps from Plaza Serrano. Ideal for couples or investment. Open kitchen and balcony with open views.',
  },
  pt: {
    market: 'AR',
    addressFull: 'Honduras 4800, Palermo Soho, Buenos Aires',
    addressPublicPart: 'Palermo Soho, Buenos Aires',
    neighborhood: 'Palermo Soho',
    priceCents: 2_450_000_000,
    currency: 'ARS',
    beds: 2,
    baths: 1,
    m2: 68,
    amenities: ['Varanda', 'Cozinha integrada', 'Pet friendly'],
    descriptionLong:
      'Loft luminoso no coração de Palermo Soho, a poucos passos da Plaza Serrano. Ideal para casais ou investimento. Cozinha integrada e varanda com vista aberta.',
  },
};

export function canonicalSampleLocale(locale: string | null | undefined): CanonicalSampleLocale {
  const mapped = locale ? CANONICAL_SAMPLE_LOCALE_MAP[locale as keyof typeof CANONICAL_SAMPLE_LOCALE_MAP] : undefined;
  if (mapped) return mapped;
  if (locale?.toLowerCase().startsWith('es')) return 'es';
  if (locale?.toLowerCase().startsWith('pt')) return 'pt';
  return 'en';
}

export function canonicalSampleCopy(locale: string | null | undefined): CanonicalSampleCopy {
  return CANONICAL_SAMPLE_COPY_BY_LOCALE[canonicalSampleLocale(locale)];
}

/** Build a non-expiring URL without touching private storage credentials. */
export function canonicalSamplePublicUrl(
  key: CanonicalSampleMediaKey,
  configuredBase: string | null | undefined =
    process.env.S3_PUBLIC_BASE_URL ?? process.env.R2_PUBLIC_BASE_URL,
): string {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  const candidate = configuredBase?.trim();
  if (!candidate) {
    return `${DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL}/${encodedKey}`;
  }
  try {
    const base = new URL(candidate);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      return `${DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL}/${encodedKey}`;
    }
    return `${base.toString().replace(/\/+$/, '')}/${encodedKey}`;
  } catch {
    return `${DEFAULT_CANONICAL_SAMPLE_PUBLIC_BASE_URL}/${encodedKey}`;
  }
}

export function canonicalSampleVideoUrl(locale: string | null | undefined): string {
  return canonicalSamplePublicUrl(CANONICAL_SAMPLE_VIDEO_KEYS[canonicalSampleLocale(locale)]);
}
