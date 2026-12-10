import { and, eq } from 'drizzle-orm';
import { db, listings } from '@reeltor/db';
import {
  CANONICAL_SAMPLE_PHOTO_KEYS,
  canonicalSampleCopy,
  canonicalSamplePublicUrl,
  canonicalSampleVideoUrl,
} from './canonical-sample-media';

export interface SamplePreview {
  id: string;
  slug: string;
  isSample: true;
  title: string;
  address: string;
  priceCents: string | null;
  currency: string | null;
  coverUrl: string;
  videoUrl: string;
  photos: SamplePreviewPhoto[];
  detailHref: string;
  videoHref: string;
}

export interface SamplePreviewPhoto {
  id: string;
  caption: string | null;
  isPublic: true;
  orderIndex: number;
  url: string;
}

export interface PreloadedSampleListing {
  id: string;
  userId: string;
  slug: string;
  isSample: boolean;
  addressPublicPart: string | null;
  addressFull: string;
  neighborhood: string | null;
  priceCents: number | null;
  currency: string;
}

function sampleLabel(locale: string): string {
  if (locale.startsWith('es')) return 'Propiedad de ejemplo';
  if (locale.startsWith('pt')) return 'Imóvel de exemplo';
  return 'Sample property';
}

function canonicalPhotos(): SamplePreviewPhoto[] {
  return CANONICAL_SAMPLE_PHOTO_KEYS.map((key, orderIndex) => ({
    id: `canonical-sample-photo-${orderIndex + 1}`,
    caption: null,
    isPublic: true,
    orderIndex,
    url: canonicalSamplePublicUrl(key),
  }));
}

/** Tenant-scoped, display-only view of the guided sample listing. */
export async function loadSamplePreview(
  userId: string,
  locale: string,
  preloadedSample?: PreloadedSampleListing,
): Promise<SamplePreview | null> {
  const sample = preloadedSample
    ? preloadedSample.userId === userId && preloadedSample.isSample
      ? preloadedSample
      : null
    : (
        await db
          .select({
            id: listings.id,
            userId: listings.userId,
            slug: listings.slug,
            isSample: listings.isSample,
            addressPublicPart: listings.addressPublicPart,
            addressFull: listings.addressFull,
            neighborhood: listings.neighborhood,
            priceCents: listings.priceCents,
            currency: listings.currency,
          })
          .from(listings)
          .where(and(eq(listings.userId, userId), eq(listings.isSample, true)))
          .limit(1)
      )[0];
  if (!sample) return null;

  const displayCopy = canonicalSampleCopy(locale);
  const title = `${sampleLabel(locale)} · ${displayCopy.neighborhood}`;
  const address = displayCopy.addressPublicPart;
  const currency = displayCopy.currency;
  const priceCents = String(displayCopy.priceCents);
  const baseHref = `/${locale}/app/listings/${sample.id}`;
  const photos = canonicalPhotos();
  const videoUrl = canonicalSampleVideoUrl(locale);
  const coverUrl = photos[0]?.url ?? canonicalSamplePublicUrl(CANONICAL_SAMPLE_PHOTO_KEYS[0]);

  return {
    id: sample.id,
    slug: sample.slug,
    isSample: true,
    title,
    address,
    priceCents,
    currency,
    coverUrl,
    videoUrl,
    photos,
    detailHref: baseHref,
    videoHref: `${baseHref}?tab=video`,
  };
}
