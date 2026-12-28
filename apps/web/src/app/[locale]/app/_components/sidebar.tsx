import type { Locale } from '@reeltor/i18n';
import { getTranslations } from 'next-intl/server';
import Image from 'next/image';
import Link from 'next/link';
import { SidebarNavItems, type SidebarItem } from './sidebar-nav-items';
import { SidebarShell } from './sidebar-shell';
import { SignOutButton } from '@/components/sign-out-button';
import { AccountMenu, type AccountSummary } from './account-menu';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  NotificationsBell,
  type BellNotification,
  type NotificationsBellLabels,
} from './notifications-bell';
import { unreadBadgeLabel } from '@/lib/inbox-read-state';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface SidebarLabels {
  ariaLabel: string;
  brand: string;
  sectionPrimary: string;
  sectionStudio: string;
  sectionSetup: string;
  sectionAccount: string;
  sectionTeam: string;
  items: {
    home: string;
    listings: string;
    inbox: string;
    leads: string;
    reports: string;
    whatsapp: string;
    videos: string;
    marketing: string;
    agenda: string;
    availability: string;
    team: string;
    companyListings: string;
    settings: string;
  };
  incompleteBadge: string;
  expand: string;
  collapse: string;
}

export async function Sidebar({
  locale,
  profileComplete,
  accountSummary,
  isAdmin = false,
  showTeam = true,
  showCompanyListings = false,
  orgSwitcher = null,
  notifications = [],
  unreadCount = 0,
  inboxUnreadCount = 0,
}: {
  locale: Locale;
  profileComplete: boolean;
  accountSummary: AccountSummary;
  isAdmin?: boolean;
  showTeam?: boolean;
  showCompanyListings?: boolean;
  orgSwitcher?: React.ReactNode;
  notifications?: BellNotification[];
  unreadCount?: number;
  inboxUnreadCount?: number;
}) {
  const [t, instance] = await Promise.all([
    getTranslations({ locale }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);

  const notificationLabels: NotificationsBellLabels = {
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

  const brand = instance.productName || 'Realtor';
  const labels: SidebarLabels = {
    ariaLabel: t('nav.ariaLabel'),
    brand: t('common.brand', { brand }),
    sectionPrimary: t('nav.sectionPrimary'),
    sectionStudio: t('nav.sectionStudio'),
    sectionSetup: t('nav.sectionSetup'),
    sectionAccount: t('nav.sectionAccount'),
    sectionTeam: t('nav.sectionTeam'),
    items: {
      home: t('nav.home'),
      listings: t('nav.listings'),
      inbox: t('nav.inbox'),
      leads: t('nav.leads'),
      reports: t('nav.reports'),
      whatsapp: t('nav.whatsapp'),
      videos: t('nav.videos'),
      marketing: t('nav.marketing'),
      agenda: t('nav.agenda'),
      availability: t('nav.availability'),
      team: t('nav.team'),
      companyListings: t('nav.companyListings'),
      settings: t('nav.settings'),
    },
    incompleteBadge: t('nav.incompleteBadge'),
    expand: t('nav.expandLabel'),
    collapse: t('nav.collapseLabel'),
  };

  const inboxBadge = unreadBadgeLabel(inboxUnreadCount);

  const primary: SidebarItem[] = [
    { id: 'home', href: '/app', label: labels.items.home, icon: 'home', exact: true },
    {
      id: 'inbox',
      href: '/app/inbox',
      label: labels.items.inbox,
      icon: 'inbox',
      badge: inboxBadge,
      badgeAria: inboxBadge
        ? t('nav.inboxUnread', { count: inboxUnreadCount })
        : undefined,
    },
    { id: 'leads', href: '/app/leads', label: labels.items.leads, icon: 'leads' },
    { id: 'listings', href: '/app/listings', label: labels.items.listings, icon: 'listings' },
    { id: 'agenda', href: '/app/agenda', label: labels.items.agenda, icon: 'agenda' },
    { id: 'reports', href: '/app/reports', label: labels.items.reports, icon: 'reports' },
  ];
  const studio: SidebarItem[] = [
    { id: 'videos', href: '/app/videos', label: labels.items.videos, icon: 'videos' },
    { id: 'marketing', href: '/app/marketing', label: labels.items.marketing, icon: 'marketing' },
  ];
  const workspaceItems: SidebarItem[] = [
    { id: 'whatsapp', href: '/app/whatsapp', label: labels.items.whatsapp, icon: 'whatsapp' },
    { id: 'availability', href: '/app/availability', label: labels.items.availability, icon: 'availability' },
    ...(showTeam
      ? [{ id: 'team', href: '/app/team', label: labels.items.team, icon: 'team' as const }]
      : []),
    ...(showTeam && showCompanyListings
      ? [
          {
            id: 'company-listings',
            href: '/app/listings/company',
            label: labels.items.companyListings,
            icon: 'companyListings' as const,
          },
        ]
      : []),
    {
      id: 'settings',
      href: '/app/settings',
      label: labels.items.settings,
      icon: 'settings',
      badge: profileComplete ? undefined : labels.incompleteBadge,
    },
  ];
  const signOutControl = await SignOutButton({ locale, menuItem: true });

  return (
    <SidebarShell
      ariaLabel={labels.ariaLabel}
      expandLabel={labels.expand}
      collapseLabel={labels.collapse}
    >
      <div className="flex min-h-16 items-center justify-center gap-2 border-b border-white/[0.08] px-2 py-2 lg:justify-between lg:px-6 lg:group-data-[collapsed=true]/sidebar:flex-col lg:group-data-[collapsed=true]/sidebar:justify-center lg:group-data-[collapsed=true]/sidebar:gap-2 lg:group-data-[collapsed=true]/sidebar:px-2 lg:group-data-[collapsed=true]/sidebar:py-3">
        <Link
          href={`/${locale}/app`}
          aria-label={labels.brand}
          className="flex items-center gap-2.5 font-display text-lg font-semibold tracking-tight text-neutral-50 transition-colors duration-150 ease-out hover:text-neutral-200"
        >
          <SidebarMark logoUrl={instance.logoUrl} />
          <span className="hidden lg:inline lg:group-data-[collapsed=true]/sidebar:hidden">
            {labels.brand}
          </span>
        </Link>
        <div className="hidden shrink-0 lg:block">
          <NotificationsBell
            locale={locale}
            unreadCount={unreadCount}
            notifications={notifications}
            labels={notificationLabels}
          />
        </div>
      </div>

      {orgSwitcher ? (
        <div
          data-testid="sidebar-workspace-switcher"
          className="border-b border-white/[0.08] px-2 py-2 lg:px-3 lg:group-data-[collapsed=true]/sidebar:px-2"
        >
          {orgSwitcher}
        </div>
      ) : null}

      <nav
        aria-label={labels.ariaLabel}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-3 lg:px-3 lg:group-data-[collapsed=true]/sidebar:px-2"
      >
        <SidebarSection title={labels.sectionPrimary}>
          <SidebarNavItems items={primary} />
        </SidebarSection>
        <SidebarSection title={labels.sectionStudio}>
          <SidebarNavItems items={studio} />
        </SidebarSection>
        <SidebarSection title={labels.sectionSetup}>
          <SidebarNavItems items={workspaceItems} />
        </SidebarSection>
      </nav>
      <AccountMenu
        account={accountSummary}
        isAdmin={isAdmin}
        labels={{
          trigger: t('accountMenu.trigger'),
          settings: t('accountMenu.settings'),
          admin: t('accountMenu.admin'),
          language: t('accountMenu.language'),
          cookies: '',
          languages: {
            en: t('localeSwitcher.fullLabel.en'),
            'es-AR': t('localeSwitcher.fullLabel.es-AR'),
            'pt-BR': t('localeSwitcher.fullLabel.pt-BR'),
          },
        }}
        signOut={signOutControl}
      />
    </SidebarShell>
  );
}

function SidebarSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-5 flex flex-col gap-0.5 first:mt-0">
      <p
        className={`mb-1.5 hidden px-3 ${APP_EYEBROW} text-neutral-500 lg:block lg:group-data-[collapsed=true]/sidebar:hidden`}
      >
        {title}
      </p>
      {children}
    </div>
  );
}

function isSafeLogoUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/');
}

function SidebarMark({ logoUrl }: { logoUrl?: string | null }) {
  if (isSafeLogoUrl(logoUrl)) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={logoUrl.trim()}
        alt=""
        aria-hidden="true"
        className="h-7 w-7 shrink-0 rounded-md object-contain"
      />
    );
  }
  return (
    <Image
      src="/brand/reeltor-mark.svg"
      alt=""
      width={28}
      height={28}
      aria-hidden="true"
      className="h-7 w-7 shrink-0"
    />
  );
}
