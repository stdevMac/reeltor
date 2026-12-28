import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowRight, ChatCircleDots, Plus } from '@phosphor-icons/react/dist/ssr';
import { APP_BTN_PRIMARY, APP_BTN_SECONDARY, APP_EYEBROW } from '@/components/app-chrome';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { getDashboardData } from '@/lib/dashboard';
import { getAgentProfileCached as getAgentProfileByUserId } from '@/lib/cached-profile';
import { getActivationState } from '@/lib/activation';
import { ActivationChecklist } from './_components/activation-checklist';
import { AdminCapabilityStrip } from './_components/admin-capability-strip';
import { isAdmin as checkIsAdmin } from '@/lib/admin';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { TestYourAiCoach } from './_components/test-your-ai-coach';
import { CreateTeamBanner } from './_components/create-team-banner';
import { SkylineBackdrop } from './_components/skyline-backdrop';
import {
  DashboardQuickActions,
  type DashboardQuickActionsLabels,
} from './_components/dashboard-quick-actions';
import { DashboardQuickCreate } from './_components/dashboard-quick-create';
import { DashboardPriorityStack } from './_components/dashboard-priority-stack';
import { ValueProofCard } from './_components/value-proof-card';
import { NeedsYouStrip } from './_components/needs-you-strip';
import { TodayCard } from './_components/today-card';
import { RecentConversations, RecentListings } from './_components/recent-activity';
import { publicProfileUrlAbsolute } from '@/lib/public-url';
import { getCoverPhotos, isPubliclyServeable } from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { listMembershipsForUser } from '@reeltor/db';
import { loadSamplePreview } from '@/lib/sample-preview';
import { SampleJourneyCard } from './_components/sample-journey-card';
import { SUPPORTED_IMPORT_PORTALS_DISPLAY } from '@/lib/supported-portals';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('home') };
}

type DayPart = 'morning' | 'afternoon' | 'evening';

/** Local hour in the agent's timezone drives the greeting; UTC would say
 *  "good morning" to a Buenos Aires agent at 9 pm. */
function dayPartIn(timezone: string | null, now: Date = new Date()): DayPart {
  let hour: number;
  try {
    hour = Number(
      new Intl.DateTimeFormat('en', {
        hour: 'numeric',
        hourCycle: 'h23',
        ...(timezone ? { timeZone: timezone } : {}),
      }).format(now),
    );
  } catch {
    hour = now.getHours();
  }
  if (Number.isNaN(hour)) hour = now.getHours();
  if (hour < 12) return 'morning';
  if (hour < 19) return 'afternoon';
  return 'evening';
}

const PRIMARY_BTN = `${APP_BTN_PRIMARY} shrink-0 whitespace-nowrap`;
const SECONDARY_BTN = `${APP_BTN_SECONDARY} shrink-0 whitespace-nowrap`;

export default async function AppDashboardPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'dashboard' });
  // UX-REVIEW-2026-05-23 M4 — the "Recent conversations" widget needs a
  // human label for `web:` buyers; the string lives in the `inbox`
  // namespace so it stays consistent with the inbox/lead screens.
  const tInbox = await getTranslations({ locale, namespace: 'inbox' });
  const tListings = await getTranslations({ locale, namespace: 'listings' });
  const user = await ensureUser();
  const profile = await getAgentProfileByUserId(user.id);
  const [data, activation, memberships, instance] = await Promise.all([
    getDashboardData(user.id, profile?.timezone ?? null),
    getActivationState(user.id),
    listMembershipsForUser(user.id),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const userIsAdmin = checkIsAdmin(user);
  const whatsappEnabled = instance.capabilities.messaging.whatsapp !== 'disabled';
  const showCreateTeamPrompt = memberships.length === 0;
  const recentListingIds = data.recent.listings.map((l) => l.id);
  const [samplePreview, coverKeys] = await Promise.all([
    data.hasListings ? Promise.resolve(null) : loadSamplePreview(user.id, locale),
    getCoverPhotos(
      data.recent.ownListingId
        ? [...recentListingIds, data.recent.ownListingId]
        : recentListingIds,
    ),
  ]);
  const coverUrls: Record<string, string> = {};
  await Promise.all(
    Object.entries(coverKeys).map(async ([listingId, r2Key]) => {
      const url = await publicDownload(r2Key, 3600).catch(() => null);
      if (url) coverUrls[listingId] = url;
    }),
  );
  const recentListingId = data.recent.ownListingId;
  const recentListingHasPhotos = recentListingId ? Boolean(coverKeys[recentListingId]) : false;

  const firstName =
    (profile?.displayName ?? user.email ?? '').split(/[\s@]/)[0] || '';
  const slug = profile?.slug ?? 'your-slug';
  // Absolute public-profile URL for the "share your page" quick action. Null
  // when no real slug is set yet (the share card is then dropped).
  const publicProfileUrl = profile?.slug
    ? publicProfileUrlAbsolute(profile.slug)
    : null;
  const greeting = t(`greeting.${dayPartIn(profile?.timezone ?? null)}`, { name: firstName });

  // Quick-create import bar reuses the proven listings.import.* copy for its
  // submit/error states; only the dashboard-specific framing is new.
  const quickCreateLabels = {
    eyebrow: t('quickActions.quickCreate.eyebrow'),
    placeholder: t('quickActions.quickCreate.placeholder'),
    submit: tListings('import.submit'),
    submitting: tListings('import.submitting'),
    manualCue: t('quickActions.quickCreate.manualCue'),
    pasteTextCue: t('quickActions.quickCreate.pasteTextCue'),
    errors: {
      unsupportedSource: tListings('import.error.unsupportedSource', {
        portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
      }),
      network: tListings('import.error.network'),
      failed: tListings('import.error.failed'),
      empty: tListings('import.error.empty'),
    },
  };

  const quickActionsLabels: DashboardQuickActionsLabels = {
    eyebrow: t('quickActions.eyebrow'),
    quickCreate: quickCreateLabels,
    actions: {
      video: {
        label: t('quickActions.video.label'),
        sublabel: t('quickActions.video.sublabel'),
      },
      connectWhatsapp: {
        label: t('quickActions.connectWhatsapp.label'),
        sublabel: t('quickActions.connectWhatsapp.sublabel'),
      },
      openInbox: {
        label: t('quickActions.openInbox.label'),
        sublabel: t('quickActions.openInbox.sublabel'),
      },
      share: {
        label: t('quickActions.share.label'),
        sublabel: t('quickActions.share.sublabel'),
      },
      marketing: {
        label: t('quickActions.marketing.label'),
        sublabel: t('quickActions.marketing.sublabel'),
      },
    },
    copy: {
      copy: t('quickActions.copy.copy'),
      copied: t('quickActions.copy.copied'),
      preview: t('quickActions.copy.preview'),
      copyAria: t('quickActions.copy.copyAria'),
    },
  };

  const firstActiveListing = data.recent.listings.find(isPubliclyServeable);
  const storefrontTestHref =
    firstActiveListing?.publicSlug
      ? `/${locale}/p/${firstActiveListing.publicSlug}`
      : profile?.slug
        ? `/${locale}/u/${profile.slug}`
        : null;
  // Opening the inbox adds an example thread.
  const hasConversations = data.recent.conversations.some((c) => !c.isDemo);

  const activationMilestones = whatsappEnabled
    ? [
        activation.profile,
        activation.personalWhatsapp && !activation.sameNumber,
        activation.workWhatsapp,
        activation.listing,
      ]
    : [activation.profile, activation.listing, hasConversations];
  const activationDone = activationMilestones.filter(Boolean).length;

  const capabilitySummary =
    instance.capabilities.videoEngine === 'slideshow' &&
    !instance.capabilities.ai &&
    !whatsappEnabled
      ? t('capabilityStrip.localDefault')
      : t('capabilityStrip.customSummary', {
          video:
            instance.capabilities.videoEngine === 'slideshow'
              ? t('capabilityStrip.videoLocal')
              : instance.capabilities.videoEngine,
          chat: whatsappEnabled
            ? 'WhatsApp + Web Chat'
            : instance.capabilities.messaging.telegram
              ? 'Telegram + Web Chat'
              : 'Web Chat',
        });

  const adminStrip = userIsAdmin ? (
    <AdminCapabilityStrip
      locale={locale}
      userId={user.id}
      summary={capabilitySummary}
      configureLabel={t('capabilityStrip.configureCta')}
      dismissLabel={t('activation.celebrationDismiss')}
    />
  ) : null;

  const activationWidget = (
    <ActivationChecklist
      state={activation}
      locale={locale}
      userId={user.id}
      whatsappEnabled={whatsappEnabled}
      storefrontHref={storefrontTestHref}
      hasConversations={hasConversations}
      labels={{
        title: t('activation.title'),
        progress: t('activation.progress', {
          done: activationDone,
          total: activationMilestones.length,
        }),
        statusDone: t('activation.statusDone'),
        statusTodo: t('activation.statusTodo'),
        profile: {
          title: t('activation.profile.title'),
          description: t('activation.profile.description', { brand }),
        },
        personalWhatsapp: {
          title: t('activation.personalWhatsapp.title'),
          description: activation.sameNumber
            ? t('activation.personalWhatsapp.sameNumberDescription')
            : t('activation.personalWhatsapp.description'),
        },
        sameNumberNote: t('activation.sameNumberNote'),
        listing: {
          title: t('activation.listing.title'),
          description: t(instance.capabilities.ai ? 'activation.listing.description' : 'activation.listing.descriptionNoAi'),
        },
        workWhatsapp: {
          title: t('activation.workWhatsapp.title'),
          description: t('activation.workWhatsapp.description'),
        },
        testStorefront: {
          title: t('activation.testStorefront.title'),
          description: t('activation.testStorefront.description'),
        },
        celebrationTitle: t('activation.celebrationTitle'),
        celebrationBody: t(
          whatsappEnabled
            ? 'activation.celebrationBody'
            : 'activation.celebrationBodyNoWhatsapp',
        ),
        celebrationDismiss: t('activation.celebrationDismiss'),
        dismissChecklist: t('activation.dismissChecklist'),
        nextStep: t('setup.nextStep'),
        continueLabel: t('setup.continue'),
      }}
    />
  );

  if (!data.hasListings) {
    const steps = (
      whatsappEnabled
        ? [
            { title: t('empty.step1Title'), body: t('empty.step1') },
            { title: t('empty.step2Title'), body: t('empty.step2') },
            { title: t('empty.step3Title'), body: t('empty.step3', { slug }) },
          ]
        : [
            { title: t('empty.webStep1Title'), body: t('empty.webStep1') },
            { title: t('empty.webStep2Title'), body: t('empty.webStep2', { slug }) },
            { title: t('empty.webStep3Title'), body: t('empty.webStep3') },
          ]
    ).map((s) => ({ ...s, body: s.body.replace(/^\d+\.\s*/, '') }));

    return (
      <section className="max-w-4xl">
        <SkylineBackdrop />
        {adminStrip}
        <p className={`${APP_EYEBROW} text-sand-200`}>
          {t('empty.eyebrow')}
        </p>
        <h1 className="font-display mt-3 text-3xl font-semibold leading-[1.05] tracking-tighter text-neutral-50 md:text-5xl">
          {greeting} {t('empty.title')}
        </h1>
        <p className="mt-4 max-w-[60ch] text-base leading-relaxed text-neutral-300">
          {t('empty.subtitle', { brand })}
        </p>

        {/* Fastest first-listing path: paste an existing Zonaprop/Bayut link
            right here. The blank-form CTA below stays as the alternative. */}
        <div className="mt-8 rounded-2xl border border-sand-300/25 bg-surface p-5 md:p-6">
          <DashboardQuickCreate locale={locale} labels={quickCreateLabels} />
          <div className="mt-4">
            <Link href={`/${locale}/app/listings/new`} className={PRIMARY_BTN}>
              <Plus size={14} weight="bold" aria-hidden="true" />
              {t('empty.cta').replace(/^\+\s*/, '')}
            </Link>
          </div>
        </div>

        <ol className="mt-8 grid grid-cols-1 gap-3 md:grid-cols-3">
          {steps.map((s, i) => (
            <li
              key={s.title}
              className="rounded-2xl border border-white/[0.08] bg-surface p-5"
            >
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-elevated text-xs font-semibold tabular-nums text-neutral-100">
                {i + 1}
              </span>
              <h2 className="mt-3 text-base font-semibold text-neutral-50">{s.title}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-neutral-400">{s.body}</p>
            </li>
          ))}
        </ol>

        {samplePreview && (
          <div className="mt-10">
            <SampleJourneyCard
              sample={samplePreview}
              createHref={`/${locale}/app/listings/new`}
              labels={{
                badge: t('sample.badge'),
                title: t('sample.title', { brand }),
                body: t('sample.body'),
                watch: t('sample.watch'),
                create: t('sample.create'),
              }}
            />
          </div>
        )}
        <div className="mt-12">{activationWidget}</div>
      </section>
    );
  }

  const activationComplete = whatsappEnabled
    ? activation.complete
    : activation.profile && activation.listing && hasConversations;

  return (
    <section>
      <SkylineBackdrop />
      {adminStrip}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-semibold leading-[1.05] tracking-tighter text-neutral-50 md:text-4xl">
            {greeting}
          </h1>
          <p className="mt-2 max-w-[58ch] text-sm text-neutral-400">
            {t('subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link href={`/${locale}/app/inbox`} className={SECONDARY_BTN}>
            <ChatCircleDots size={15} weight="fill" aria-hidden="true" />
            {t('openInbox')}
          </Link>
          <Link href={`/${locale}/app/listings/new`} className={PRIMARY_BTN}>
            <Plus size={14} weight="bold" aria-hidden="true" />
            {t('newListing').replace(/^\+\s*/, '')}
          </Link>
        </div>
      </header>

      {showCreateTeamPrompt && (
        <CreateTeamBanner
          userId={user.id}
          teamHref={`/${locale}/app/team`}
          labels={{
            title: t('createTeamPrompt.title'),
            body: t('createTeamPrompt.body'),
            cta: t('createTeamPrompt.cta'),
            dismiss: t('createTeamPrompt.dismiss'),
          }}
        />
      )}

      <div className="mt-6 space-y-4">
        <TestYourAiCoach
          userId={user.id}
          locale={locale}
          workWhatsappReady={activation.workWhatsapp}
          hasActiveListing={data.metrics.activeListings > 0}
          whatsappEnabled={whatsappEnabled}
          storefrontHref={storefrontTestHref}
          labels={{
            title: t(instance.capabilities.ai ? 'testAi.title' : 'testAi.titleNoAi'),
            body: t('testAi.body'),
            step1: t('testAi.step1'),
            step1WebChat: t('testAi.step1WebChat'),
            step2: t('testAi.step2'),
            step3: t('testAi.step3'),
            step3WebChat: t('testAi.step3WebChat'),
            ctaWhatsapp: t('testAi.ctaWhatsapp'),
            ctaWebChat: t('testAi.ctaWebChat'),
            ctaListing: t('testAi.ctaListing'),
            dismiss: t('testAi.dismiss'),
          }}
        />
        {data.metrics.activeListings === 0 && (
          <div
            role="status"
            data-testid="no-active-inventory-alert"
            className="rounded-2xl border surface-warning px-5 py-4"
          >
            <p className="text-sm font-medium text-amber-100">
              {t('noActiveInventory.title')}
            </p>
            <p className="mt-1.5 max-w-[62ch] text-sm leading-relaxed text-neutral-300">
              {t('noActiveInventory.body')}
            </p>
            <Link
              href={`/${locale}/app/listings`}
              className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-amber-200 transition-colors duration-150 ease-out hover:text-amber-100"
            >
              {t('noActiveInventory.cta')}
              <ArrowRight size={12} weight="bold" aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>

      <DashboardPriorityStack
        metrics={
          <NeedsYouStrip
            locale={locale}
            hotLeads={data.metrics.hotLeads}
            awaitingReply={data.metrics.awaitingReplyThreads}
            viewingsToday={data.today.viewings.length}
            labels={{
              title: t('needsYou.title'),
              allClear: t(
                instance.capabilities.ai ? 'needsYou.allClear' : 'needsYou.allClearNoAi',
              ),
              hotLeads: t('needsYou.hotLeads'),
              hotLeadsHint: t('needsYou.hotLeadsHint'),
              awaitingReply: t('needsYou.awaitingReply'),
              awaitingReplyHint: t('needsYou.awaitingReplyHint'),
              viewingsToday: t('needsYou.viewingsToday'),
              viewingsTodayHint: t('needsYou.viewingsTodayHint'),
            }}
          />
        }
        videoBalance={null}
        quickActions={
          <DashboardQuickActions
            locale={locale}
            whatsappPaired={activation.workWhatsapp}
            whatsappEnabled={whatsappEnabled}
            recentListingId={recentListingId}
            publicProfileUrl={publicProfileUrl}
            recentListingHasPhotos={recentListingHasPhotos}
            labels={quickActionsLabels}
          />
        }
      />

      {/* Setup sits right under triage while the agent is still ramping so
          the next unblocking step is never below the fold. Once complete it
          becomes a one-time celebration and then renders nothing. */}
      {!activationComplete && <div className="mt-10">{activationWidget}</div>}

      <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ValueProofCard
          locale={locale}
          speed={data.valueProof.speed}
          stats={data.valueProof.stats}
          labels={{
            title: t(instance.capabilities.ai ? 'valueProof.title' : 'valueProof.titleNoAi'),
            since: t('valueProof.since'),
            speedTitle: t('valueProof.speedTitle'),
            speedAi: t(instance.capabilities.ai ? 'valueProof.speedAi' : 'valueProof.speedAiNoAi'),
            speedHuman: t('valueProof.speedHuman'),
            speedIndustry: t('valueProof.speedIndustry'),
            speedNoData: t('valueProof.speedNoData'),
            enquiries: t('valueProof.enquiries'),
            resolved: t('valueProof.resolved'),
            offHours: t('valueProof.offHours'),
            viewings: t('valueProof.viewings'),
            empty: t(instance.capabilities.ai ? 'valueProof.empty' : 'valueProof.emptyNoAi'),
            unit: {
              seconds: t.raw('valueProof.unit.seconds'),
              minutes: t.raw('valueProof.unit.minutes'),
              hours: t.raw('valueProof.unit.hours'),
            },
          }}
        />
        <TodayCard
          locale={locale}
          timezone={profile?.timezone ?? null}
          today={data.today}
          labels={{
            title: t('today.title'),
            viewingsTitle: t('today.viewingsTitle'),
            noViewings: t('today.noViewings'),
            overnightLeads: t('today.overnightLeads'),
            overnightMessages: t('today.overnightMessages'),
            since: t('today.since'),
            unnamedBuyer: tInbox('webBuyer'),
          }}
        />
      </div>

      {activationComplete && <div className="mt-10">{activationWidget}</div>}

      <div className="mt-12 grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-8">
        <RecentConversations
          locale={locale}
          conversations={data.recent.conversations}
          // Without a WhatsApp transport there is nothing to connect: offer the
          // share link instead of a setup page that cannot finish.
          whatsappPaired={activation.workWhatsapp || !whatsappEnabled}
          publicProfileUrl={publicProfileUrl}
          labels={{
            title: t('recentConversations'),
            viewAll: t('viewAllConversations').replace(/\s*→\s*$/, ''),
            emptyTitle: t('recent.emptyTitle'),
            emptyBody: t(whatsappEnabled ? 'recent.emptyBody' : 'recent.emptyBodyNoWhatsapp'),
            emptyCtaWhatsapp: t('recent.emptyCtaWhatsapp'),
            emptyCtaListing: t('recent.emptyCtaListing'),
            emptyCtaShare: t('recent.emptyCtaShare'),
            webBuyer: tInbox('webBuyer'),
            waBuyer: tInbox('waBuyer'),
            awaiting: t('recent.awaiting'),
            aiHandling: instance.capabilities.ai ? t('recent.aiHandling') : null,
            idle: t('recent.idle'),
          }}
        />
        <RecentListings
          locale={locale}
          listings={data.recent.listings}
          coverUrls={coverUrls}
          statusLabel={(status) => tListings(`status.${status}` as 'status.active')}
          labels={{
            title: t('recentListings'),
            viewAll: t('viewAllListings').replace(/\s*→\s*$/, ''),
            empty: t('noRecentListings'),
            newListing: t('newListing').replace(/^\+\s*/, ''),
          }}
        />
      </div>
    </section>
  );
}
