import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { CATALOGUE_AR, findDemoListingSeed, resolveDemoListingCopy } from '@reeltor/db';
import {
  demoCatalogueCoverUrl,
  demoCataloguePhotos,
} from '@/lib/demo-catalogue-media';
import { formatPrice } from '@/lib/format-price';
import { loadStorageImageDataUri } from '@/lib/og/load-image-data-uri';
import { MarketingOgCard, OG_SIZE } from '@/lib/og/marketing-card';
import { getInstanceConfig } from '@/lib/instance-config';

// Per-listing card for the demo showcase, built from the immutable catalogue
// (copy, price, cover) so it needs no DB round-trip and renders even when the
// seeded rows are being repaired. Unknown slugs fall back to the hub card.
export const runtime = 'nodejs';
export const revalidate = 3600;
export const alt = 'Demo listing';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<ImageResponse> {
  const { locale, slug } = await params;
  const [t, tl, og, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'demo' }),
    getTranslations({ locale, namespace: 'publicListing' }),
    getTranslations({ locale, namespace: 'og' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const seed = findDemoListingSeed(CATALOGUE_AR, slug);
  if (!seed) {
    return new ImageResponse(
      <MarketingOgCard brand={brand} eyebrow={og('demoEyebrow')} title={t('bannerTitle', { brand })} subtitle={t('bannerBody')} />,
      { ...size },
    );
  }
  const copy = resolveDemoListingCopy(seed, locale, CATALOGUE_AR.webLocale);
  const firstKey = demoCataloguePhotos(slug)[0]?.r2Key;
  const cover =
    (await loadStorageImageDataUri(firstKey)) ?? demoCatalogueCoverUrl(slug);
  const chips = [
    formatPrice(seed.priceCents, seed.currency, locale, seed.operationType),
    tl('factBeds', { count: seed.beds }),
    tl('factBaths', { count: seed.baths }),
    `${seed.m2} m²`,
  ];

  return new ImageResponse(
    (
      <MarketingOgCard
        brand={brand}
        eyebrow={og('demoEyebrow')}
        title={copy.addressPublicPart}
        subtitle={copy.descriptionLong}
        chips={chips}
        photos={cover ? [cover] : []}
      />
    ),
    { ...size },
  );
}
