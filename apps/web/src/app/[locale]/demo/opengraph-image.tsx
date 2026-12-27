import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { CATALOGUE_AR } from '@reeltor/db';
import {
  demoCatalogueCoverUrl,
  demoCataloguePhotos,
} from '@/lib/demo-catalogue-media';
import { loadStorageImageDataUri } from '@/lib/og/load-image-data-uri';
import { MarketingOgCard, OG_SIZE } from '@/lib/og/marketing-card';
import { getInstanceConfig } from '@/lib/instance-config';

// Social card for the demo hub: the three catalogue covers fanned next to the
// live-demo headline, so a WhatsApp or LinkedIn share shows real listings
// instead of the generic brand card. Catalogue keys are immutable public R2
// objects, so no presigning is involved.
export const runtime = 'nodejs';
export const revalidate = 3600;
export const alt = 'Live demo';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<ImageResponse> {
  const { locale } = await params;
  const [t, og, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'demo' }),
    getTranslations({ locale, namespace: 'og' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const photos = (
    await Promise.all(
      CATALOGUE_AR.listings.slice(0, 3).map(async (l) => {
        const key = demoCataloguePhotos(l.slug)[0]?.r2Key;
        return (
          (await loadStorageImageDataUri(key)) ?? demoCatalogueCoverUrl(l.slug)
        );
      }),
    )
  ).filter((u): u is string => !!u);

  return new ImageResponse(
    (
      <MarketingOgCard
        brand={brand}
        eyebrow={og('demoEyebrow')}
        title={t('bannerTitle', { brand })}
        subtitle={t('bannerBody')}
        chips={[
          og('demoChipListings', { count: CATALOGUE_AR.listings.length }),
          og('demoChipChat'),
        ]}
        photos={photos}
      />
    ),
    { ...size },
  );
}
