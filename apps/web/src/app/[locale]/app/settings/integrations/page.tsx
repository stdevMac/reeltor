import Link from 'next/link';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { requireAdmin } from '@/lib/admin';
import { APP_EYEBROW } from '@/components/app-chrome';
import { IntegrationsHub } from '../_components/integrations-hub';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'settings' });
  return { title: t('integrations.title') };
}

export default async function SettingsIntegrationsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireAdmin();
  const t = await getTranslations({ locale, namespace: 'settings' });

  return (
    <section className="max-w-[920px]">
      <Link
        href={`/${locale}/app/settings`}
        className="-my-2 inline-flex min-h-9 items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-100"
      >
        <span aria-hidden="true">←</span> {t('integrations.backToSettings')}
      </Link>
      <div className="mt-4">
        <p className={`${APP_EYEBROW} text-sand-300`}>{t('integrations.eyebrow')}</p>
        <h1 className="mt-2 font-display text-[28px] font-semibold leading-[1.1] tracking-tighter text-neutral-50">
          {t('integrations.title')}
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-neutral-400">
          {t('integrations.subtitle')}
        </p>
      </div>
      <div className="mt-8">
        <IntegrationsHub />
      </div>
    </section>
  );
}
