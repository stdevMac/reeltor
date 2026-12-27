import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { getHelpArticle } from '@/content/help';
import { MarketingOgCard, OG_SIZE } from '@/lib/og/marketing-card';
import { getInstanceConfig } from '@/lib/instance-config';

// Per-article card so a shared help link previews the question it answers.
export const runtime = 'nodejs';
export const revalidate = 3600;
export const alt = 'Help article';
export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<ImageResponse> {
  const { locale, slug } = await params;
  const [t, og, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'help' }),
    getTranslations({ locale, namespace: 'og' }),
    getInstanceConfig().catch(() => null),
  ]);
  const article = getHelpArticle(locale, slug);
  return new ImageResponse(
    (
      <MarketingOgCard
        brand={instance?.productName || 'Realtor'}
        eyebrow={og('helpEyebrow')}
        title={article?.title ?? t('indexTitle')}
        subtitle={article?.summary ?? t('indexIntro')}
      />
    ),
    { ...size },
  );
}
