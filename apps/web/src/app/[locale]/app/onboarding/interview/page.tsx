import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { getAgentProfileCached } from '@/lib/cached-profile';
import { loadSampleVideoUrl } from '@/lib/sample-video';
import { getAppOrgContextCached } from '@/lib/org-context';
import { InterviewChat } from '@/components/onboarding/interview-chat';
import { completeInterview } from './_actions';
import { getInstanceConfig } from '@/lib/instance-config';
import { knownMarket } from '@reeltor/listings/markets';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'interview' });
  return { title: t('metadataTitle') };
}

export default async function InterviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ intent?: string }>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const user = await ensureUser(); // gate already ensures auth; this also primes the user row
  const profile = await getAgentProfileCached(user.id);
  const { org } = await getAppOrgContextCached();
  const teamIntent = sp.intent === 'team';
  const [t, tListings, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'interview' }),
    getTranslations({ locale, namespace: 'listings' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance?.productName || 'Realtor';

  const labels: Record<string, string> = {
    title: t('metadataTitle'),
    intro: t('intro'),
    nameLabel: t('nameLabel'),
    nameQ: t('nameQ'),
    aiName: t('aiName'),
    aiNamePlaceholder: t('aiNamePlaceholder'),
    aiNameHint: t('aiNameHint'),
    focusQ: t('focusQ'),
    focusBuyer: t('focusBuyer'),
    focusListing: t('focusListing'),
    focusBoth: t('focusBoth'),
    specialtyLabel: t('specialtyLabel'),
    specialtyHelp: t('specialtyHelp'),
    specialtyPlaceholder: t('specialtyPlaceholder'),
    cityLabel: t('cityLabel'),
    whereQ: t('whereQ'),
    wherePlaceholder: t('wherePlaceholder'),
    langQ: t('langQ'),
    marketLabel: t('marketLabel'),
    marketHelp: t('marketHelp'),
    phoneSavedAs: t('phoneSavedAs'),
    phoneLabel: t('phoneLabel'),
    phoneHelp: t('phoneHelp'),
    phoneQ: t('phoneQ', { brand }),
    phonePlaceholder: t('phonePlaceholder'),
    phoneSkip: t('phoneSkip'),
    listingLabel: t('listingLabel'),
    listingHelp: t('listingHelp', { brand }),
    listingQ: t('listingQ'),
    listingPlaceholder: t('listingPlaceholder'),
    listingSkip: t('listingSkip'),
    wowTitle: t('wowTitle'),
    unfinishedBanner: t('unfinishedBanner'),
    wowSubtitle: t('wowSubtitle'),
    wowCta: t('wowCta'),
    wowCtaPaid: t('wowCtaPaid'),
    wowCtaImported: t('wowCtaImported'),
    wowCtaTeam: t('wowCtaTeam'),
    wowCtaViewer: t('wowCtaViewer'),
    next: t('next'),
    back: t('back'),
    saving: t('saving'),
    // Resolved statically, never from a server code: next-intl renders the raw
    // key path when a message is missing, so the code -> key mapping lives in
    // _error-message.ts and only ever indexes this already-resolved bag.
    error: t('error'),
    errorInvalidName: t('errorInvalidName'),
    errorInvalidCity: t('errorInvalidCity'),
    errorInvalidPhone: t('errorInvalidPhone'),
    errorInvalidListing: t('errorInvalidListing'),
    errorSlugTaken: t('errorSlugTaken'),
    errorViewerReadOnly: t('errorViewerReadOnly'),
    errorUnauthorized: t('errorUnauthorized'),
    errorSameNumber: t('errorSameNumber'),
  };

  const sampleVideoUrl = await loadSampleVideoUrl(locale);

  return (
    <InterviewChat
      locale={locale}
      userId={user.id}
      initial={
        profile
          ? {
              displayName: profile.displayName,
              focus: profile.focus,
              specialty: profile.specialty,
              city: profile.city,
              languages: profile.languages,
              personalWhatsappE164: profile.personalWhatsappE164,
              aiName: profile.aiName,
              market: knownMarket(profile.market, null),
              listingUrl: profile.onboardingListingUrl,
            }
          : user.name?.trim()
            ? // First run: Google (or the magic-link form) already told us the
              // name, so the very first question arrives answered.
              {
                displayName: user.name.trim(),
                focus: null,
                specialty: null,
                city: null,
                languages: [],
                personalWhatsappE164: null,
              }
            : null
      }
      labels={labels}
      marketLabels={{
        AR: tListings('marketOptions.AR'),
        BR: tListings('marketOptions.BR'),
        UAE: tListings('marketOptions.UAE'),
        US: tListings('marketOptions.US'),
        MX: tListings('marketOptions.MX'),
        ES: tListings('marketOptions.ES'),
        UK: tListings('marketOptions.UK'),
      }}
      sampleVideoUrl={sampleVideoUrl}
      paid={true}
      whatsappEnabled={instance?.capabilities.messaging.whatsapp !== 'disabled'}
      viewer={org?.role === 'viewer'}
      teamIntent={teamIntent}
      billingHref={`/${locale}/app/listings/new`}
      listingsNewHref={`/${locale}/app/listings/new`}
      companyListingsHref={`/${locale}/app/listings/company`}
      welcomeTeamHref={`/${locale}/app/team`}
      action={completeInterview}
    />
  );
}
