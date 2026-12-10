import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { HELP_SLUGS } from '@/content/help';
import { MarketingOgCard, OG_SIZE } from '@/lib/og/marketing-card';

export const runtime = 'nodejs';
export const revalidate = 3600;
export const alt = 'Realtor help centre';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<ImageResponse> {
  const { locale } = await params;
  const [t, og] = await Promise.all([
    getTranslations({ locale, namespace: 'help' }),
    getTranslations({ locale, namespace: 'og' }),
  ]);
  return new ImageResponse(
    (
      <MarketingOgCard
        eyebrow={og('helpEyebrow')}
        title={t('indexTitle')}
        subtitle={t('indexIntro')}
        chips={[og('helpChipArticles', { count: HELP_SLUGS.length })]}
      />
    ),
    { ...size },
  );
}
