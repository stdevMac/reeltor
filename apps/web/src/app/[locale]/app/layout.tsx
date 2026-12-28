import Link from 'next/link';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { isLocale, type Locale } from '@reeltor/i18n';
import {
  ensureUserCached as ensureUser,
  syncUserLocale,
} from '@/lib/ensure-user';
import { isAdmin as checkIsAdmin } from '@/lib/admin';
import { getAgentProfileCached as getAgentProfileByUserId } from '@/lib/cached-profile';
import {
  countUnreadNotifications,
  getOrgContext,
  listMembershipsForUser,
  listNotifications,
  type NotificationRow,
} from '@reeltor/db';
import { decideAppGate } from '@/lib/app-gate';
import { isProfileComplete } from '@/lib/profile-gate';
import { countUnreadConversations } from '@/lib/inbox-read-state';
import { Sidebar } from './_components/sidebar';
import {
  NotificationsBell,
  type BellNotification,
} from './_components/notifications-bell';
import { OrgSwitcher } from './_components/org-switcher';
import { LocaleSwitcher } from './_components/locale-switcher';
import {
  CommandPalette,
  type PaletteItem,
} from './_components/command-palette';
import { HardRedirect } from './_components/hard-redirect';
import { MobileTabBar } from './_components/mobile-tab-bar';
import { ToastProvider } from '@/components/toast';
import { FirstLeadToast } from './_components/first-lead-toast';
import { TimezoneSync } from './_components/timezone-sync';
import { SkylineBackdrop } from './_components/skyline-backdrop';
import { RouteMessagesProvider } from '@/components/route-messages';
import { MAIN_CONTENT_ID, SkipLink } from '@/components/skip-link';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

const localePrefixRe = /^\/(en|es-AR|pt-BR)(?=\/|$)/;

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

type AppTranslation = (key: string) => string;

export function appCommandPaletteItems(
  locale: string,
  t: AppTranslation,
  includeTeam = true,
): PaletteItem[] {
  const teamItem: PaletteItem[] = includeTeam
    ? [{ id: 'team', label: t('nav.team'), href: `/${locale}/app/team` }]
    : [];
  return [
    { id: 'home', label: t('nav.home'), href: `/${locale}/app` },
    { id: 'listings', label: t('nav.listings'), href: `/${locale}/app/listings` },
    { id: 'listings-new', label: t('listings.newAction'), href: `/${locale}/app/listings/new` },
    { id: 'inbox', label: t('nav.inbox'), href: `/${locale}/app/inbox` },
    { id: 'leads', label: t('nav.leads'), href: `/${locale}/app/leads` },
    { id: 'whatsapp', label: t('nav.whatsapp'), href: `/${locale}/app/whatsapp` },
    { id: 'videos', label: t('nav.videos'), href: `/${locale}/app/videos` },
    { id: 'marketing', label: t('nav.marketing'), href: `/${locale}/app/marketing` },
    { id: 'agenda', label: t('nav.agenda'), href: `/${locale}/app/agenda` },
    { id: 'reports', label: t('nav.reports'), href: `/${locale}/app/reports` },
    { id: 'availability', label: t('nav.availability'), href: `/${locale}/app/availability` },
    ...teamItem,
    { id: 'settings', label: t('nav.settings'), href: `/${locale}/app/settings` },
  ];
}

export default async function LocaleAppLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!isLocale(locale)) notFound();
  const typedLocale: Locale = locale;

  const user = await ensureUser();
  const h = await headers();
  const pathname = h.get('x-pathname') ?? '';
  const stripped =
    pathname.length > 0 ? pathname.replace(localePrefixRe, '') || '/' : '';
  const isOnboarding = stripped.startsWith('/app/onboarding');
  const isAdminRoute = stripped.startsWith('/app/admin');

  if (isAdminRoute && !checkIsAdmin(user)) notFound();

  const [t, instanceConfig] = await Promise.all([
    getTranslations({ locale }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instanceConfig.productName || 'Realtor';
  const copyrightText = `© ${new Date().getFullYear()} ${instanceConfig.companyName || brand}`;
  if (user.locale !== typedLocale) {
    await syncUserLocale(user.id, typedLocale);
  }
  const profile = await getAgentProfileByUserId(user.id);
  const whatsappEnabled = instanceConfig.capabilities.messaging.whatsapp !== 'disabled';
  const profileComplete = isProfileComplete(profile, { whatsappEnabled });

  const isAdmin = checkIsAdmin(user);
  const gate = decideAppGate({
    stripped,
    profileComplete,
    isAdmin,
  });
  if (gate.redirectTo) {
    const target = `/${typedLocale}${gate.redirectTo}`;
    // The target shares this layout. On a client-side navigation the router
    // reuses the layout it just fetched, so redirect() here would run again for
    // the target and loop forever on a blank page. Only documents ask for HTML.
    const accept = h.get('accept');
    if (accept && !accept.includes('text/html')) return <HardRedirect href={target} />;
    redirect(target);
  }

  let profileAvatarUrl: string | null = null;
  if (profile?.avatarR2Key) {
    try {
      profileAvatarUrl = await publicDownload(profile.avatarR2Key, 3600);
    } catch {
      profileAvatarUrl = null;
    }
  }
  const accountSummary = {
    name:
      profile?.displayName?.trim() ||
      user.name?.trim() ||
      user.brandName?.trim() ||
      user.email.split('@')[0] ||
      user.email,
    email: user.email,
    image: profileAvatarUrl ?? user.image ?? null,
    fallbackImage: profileAvatarUrl ? user.image ?? null : null,
    planLabel: t('accountMenu.plan.managed'),
    locale: typedLocale,
  };

  const [orgCtx, memberships] = await Promise.all([
    getOrgContext(user.id),
    listMembershipsForUser(user.id),
  ]);
  const orgRole = orgCtx?.role ?? null;
  const showTeam = true;
  const showCompanyListings = orgRole === 'manager' || orgRole === 'viewer';
  const ownsActiveOrg = !!orgCtx && orgCtx.org.ownerUserId === user.id;

  const orgSwitcher =
    memberships.length > 0 ? (
      <OrgSwitcher
        current={user.activeOrgId ?? null}
        options={memberships.map((m) => ({ id: m.org.id, name: m.org.name }))}
        showPersonal={!ownsActiveOrg}
        personalLabel={t('nav.personalWorkspace')}
        ariaLabel={t('nav.switchWorkspace')}
        errorLabel={t('team.errors.generic')}
      />
    ) : null;

  let bellUnread = 0;
  let bellNotifications: BellNotification[] = [];
  let inboxUnread = 0;
  try {
    const [unread, rows, inbox] = await Promise.all([
      countUnreadNotifications(user.id),
      listNotifications(user.id, 20),
      countUnreadConversations(user.id),
    ]);
    bellUnread = unread;
    bellNotifications = rows.map(toBellNotification);
    inboxUnread = inbox;
  } catch {
    bellUnread = 0;
    bellNotifications = [];
    inboxUnread = 0;
  }

  const notificationLabels = {
    title: t('notifications.title'),
    empty: t('notifications.empty'),
    close: t('notifications.close'),
    markRead: t('notifications.markRead'),
    markReadError: t('notifications.markReadError'),
    memberJoined: t.raw('notifications.memberJoined') as string,
    memberLeft: t.raw('notifications.memberLeft') as string,
    capReached: t.raw('notifications.capReached') as string,
    billingDisputeOpened: t('notifications.billingDisputeOpened'),
    leadUnclaimed: t('notifications.leadUnclaimed'),
    leadAssigned: t('notifications.leadAssigned'),
    leadDormantWarning: t('notifications.leadDormantWarning'),
    leadMatchesListing: t.raw('notifications.leadMatchesListing') as string,
    kindVideo: t('notifications.kindVideo'),
    kindMessage: t('notifications.kindMessage'),
    kindTouchup: t('notifications.kindTouchup'),
  };
  const mobileNotifications = (
    <NotificationsBell
      locale={typedLocale}
      unreadCount={bellUnread}
      notifications={bellNotifications}
      labels={notificationLabels}
    />
  );

  if (isOnboarding || isAdminRoute) {
    return (
      <RouteMessagesProvider route="app" locale={typedLocale}>
        <ToastProvider dismissLabel={t('common.dismiss')}>
          <div
            className={
              'flex min-h-[100dvh] flex-col bg-canvas text-neutral-100' +
              (isOnboarding
                ? ' pb-[calc(60px+env(safe-area-inset-bottom))] lg:pb-0'
                : '')
            }
          >
            <SkipLink label={t('common.skipToContent')} />
            <div className="flex-1">
              <SkylineBackdrop />
              <main
                id={MAIN_CONTENT_ID}
                tabIndex={-1}
                className="relative z-[1] mx-auto w-full max-w-[1280px] px-6 py-10 outline-none md:px-10 md:py-14"
              >
                {children}
              </main>
            </div>
            <footer className="border-t border-white/[0.08]">
              <div className="mx-auto flex w-full max-w-[1280px] items-center justify-end px-6 py-4 md:px-10">
                <span className="font-mono text-xs tabular-nums text-neutral-400">
                  {copyrightText}
                </span>
              </div>
            </footer>
            <LocaleSwitcher currentLocale={typedLocale} />
            {isOnboarding && (
              <MobileTabBar
                locale={typedLocale}
                account={accountSummary}
                isAdmin={isAdmin}
                showTeam={showTeam}
                showCompanyListings={showCompanyListings}
                workspaceSwitcher={orgSwitcher}
                notifications={mobileNotifications}
              />
            )}
          </div>
        </ToastProvider>
      </RouteMessagesProvider>
    );
  }

  return (
    <RouteMessagesProvider route="app" locale={typedLocale}>
      <ToastProvider dismissLabel={t('common.dismiss')}>
        <div className="flex min-h-[100dvh] bg-canvas pb-[calc(60px+env(safe-area-inset-bottom))] text-neutral-100 lg:pb-0">
          <SkipLink label={t('common.skipToContent')} />
          <Sidebar
            locale={typedLocale}
            profileComplete={profileComplete}
            accountSummary={accountSummary}
            isAdmin={isAdmin}
            showTeam={showTeam}
            showCompanyListings={showCompanyListings}
            orgSwitcher={orgSwitcher}
            notifications={bellNotifications}
            unreadCount={bellUnread}
            inboxUnreadCount={inboxUnread}
          />

          <div className="flex min-w-0 flex-1 flex-col">
            {!profileComplete && (
              <OnboardingBanner
                locale={typedLocale}
                message={t('settings.incompleteBanner', { brand })}
                cta={t('settings.incompleteBannerCta')}
              />
            )}

            <main
              id={MAIN_CONTENT_ID}
              tabIndex={-1}
              className="mx-auto w-full max-w-[1280px] flex-1 px-6 py-10 outline-none md:px-10 md:py-14"
            >
              <FirstLeadToast locale={typedLocale} />
              {profile && !profile.timezone && <TimezoneSync />}
              {children}
            </main>

            <footer className="border-t border-white/[0.08]">
              <div className="mx-auto flex w-full max-w-[1280px] items-center justify-end px-6 py-4 md:px-10">
                <span className="font-mono text-xs tabular-nums text-neutral-400">
                  {copyrightText}
                </span>
              </div>
            </footer>
          </div>

          <MobileTabBar
            locale={typedLocale}
            account={accountSummary}
            isAdmin={isAdmin}
            showTeam={showTeam}
            showCompanyListings={showCompanyListings}
            workspaceSwitcher={orgSwitcher}
            notifications={mobileNotifications}
          />
          <CommandPalette
            locale={typedLocale}
            labels={{
              openLabel: t('palette.openLabel'),
              triggerHint: t('palette.triggerHint'),
              placeholder: t('palette.placeholder'),
              noResults: t('palette.noResults'),
              closeLabel: t('palette.closeLabel'),
            }}
            items={appCommandPaletteItems(locale, t as AppTranslation, showTeam)}
          />
        </div>
      </ToastProvider>
    </RouteMessagesProvider>
  );
}

export function toBellNotification(row: NotificationRow): BellNotification {
  const data = (row.data ?? {}) as {
    name?: unknown;
    kind?: unknown;
    count?: unknown;
  };
  return {
    id: row.id,
    kind: row.kind as BellNotification['kind'],
    data: {
      name: typeof data.name === 'string' ? data.name : undefined,
      kind: typeof data.kind === 'string' ? data.kind : undefined,
      count: typeof data.count === 'number' ? data.count : undefined,
    },
    createdAt: row.createdAt.toISOString(),
    read: row.readAt !== null,
  };
}

export function splitBannerMessage(message: string): {
  eyebrow: string;
  body: string;
} {
  const idx = message.indexOf(' · ');
  if (idx === -1) return { eyebrow: '', body: message };
  return {
    eyebrow: message.slice(0, idx),
    body: message.slice(idx + ' · '.length),
  };
}

function OnboardingBanner({
  locale,
  message,
  cta,
}: {
  locale: Locale;
  message: string;
  cta: string;
}) {
  const { eyebrow, body } = splitBannerMessage(message);
  return (
    <div className="border-b border-sand-300/20 bg-surface">
      <div className="mx-auto flex w-full max-w-[1280px] items-center justify-between gap-4 px-6 py-2 md:pl-10 md:pr-36">
        <p className="text-xs text-neutral-200">
          {eyebrow && (
            <span className="mr-2 font-sans text-xs font-medium text-sand-200">
              {eyebrow}
            </span>
          )}
          <span className="text-neutral-200">{body}</span>
        </p>
        <Link
          href={`/${locale}/app/onboarding/interview`}
          className="shrink-0 rounded-lg bg-sand-200 px-3 py-1.5 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100"
        >
          {cta}
        </Link>
      </div>
    </div>
  );
}
