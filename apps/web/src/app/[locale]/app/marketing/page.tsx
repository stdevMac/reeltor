import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { loadMarketingPageData } from '@/lib/marketing/loaders';
import { normalizeTemplate } from '@/lib/marketing/model';
import { agentProfile, db } from '@reeltor/db';
import { eq } from 'drizzle-orm';
import { PostReady } from './_components/post-ready';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'marketingTab' });
  return { title: t('title') };
}

export default async function MarketingPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ listing?: string; template?: string; post?: string }>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'marketingTab' });
  const user = await ensureUser();
  const [data, profileRows] = await Promise.all([
    loadMarketingPageData(user.id, locale),
    db
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
  ]);
  const timeZone = profileRows[0]?.timezone || 'UTC';
  const initialTemplate = normalizeTemplate(sp.template) ?? undefined;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-4xl">
            {t('title')}
          </h1>
          <p className="mt-1 text-sm text-neutral-400">{t('subtitle')}</p>
          {data.ownListingsOnly && (
            <p className="mt-1 max-w-2xl text-sm text-neutral-400">
              {t('ownListingsOnly')}
            </p>
          )}
        </div>
      </header>
      <PostReady
        listings={data.listings}
        posts={data.posts}
        opportunities={data.opportunities}
        postCredits={data.postCredits}
        touchupCredits={data.touchupCredits}
        samplePreview={data.samplePreview}
        locale={locale}
        timeZone={timeZone}
        initialListingId={sp.listing}
        initialPostId={sp.post}
        initialTemplate={initialTemplate}
      />
    </div>
  );
}
