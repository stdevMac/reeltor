// UX-5 / RESP-1: bottom tab bar for screens below the lg breakpoint.
// The icon-only sidebar rail ate 40-64px of horizontal space at 390px
// with no labels and no toggle; this replaces it on small screens with
// a 4-up bottom tab bar that uses the same icon set + a label, matching
// the iOS/Android pattern agents already know from native apps.
//
// The sidebar stays mounted but is hidden via `lg:flex hidden` so we
// only render one navigation surface at a time.

import type { Locale } from '@reeltor/i18n';
import { getTranslations } from 'next-intl/server';
import { MoreButton } from './more-button';
import { MobileTabItems } from './mobile-tab-items';
import type { AccountSummary } from './account-menu';
import { SignOutButton } from '@/components/sign-out-button';

export async function MobileTabBar({
  locale,
  account,
  isAdmin = false,
  showTeam = false,
  showCompanyListings = false,
  workspaceSwitcher = null,
  notifications = null,
}: {
  locale: Locale;
  account: AccountSummary;
  /** Server-verified via isAdminEmail(); surfaces Admin in the mobile More sheet. */
  isAdmin?: boolean;
  /**
   * Render the Team entry in the mobile More sheet. Gated identically to the
   * desktop sidebar Team nav (layout.tsx `showTeam`): brokerage members/owners
   * and plan-eligible solo operators. Without this a member had NO way to reach
   * the Team tab (cap/usage/leave) on a phone.
   */
  showTeam?: boolean;
  /**
   * Render the Company listings entry (managers/viewers only), mirroring the
   * desktop sidebar gate (Feature 3). Kept out of the agent/solo mobile sheet.
   */
  showCompanyListings?: boolean;
  /** Shared workspace switcher projection (UX-02). */
  workspaceSwitcher?: React.ReactNode;
  /** Shared notifications bell projection (UX-02 / NOTIF-03). */
  notifications?: React.ReactNode;
}) {
  const t = await getTranslations({ locale });
  const signOut = await SignOutButton({ locale });
  // 4 primary link tabs + "More" overflow. These mirror the top of the desktop
  // sidebar's primary group so a phone user can still reach Home — previously
  // Home, Videos and Availability had NO mobile entry at all, and Billing
  // (a secondary "account" item on desktop) was wrongly promoted here.
  const items = [
    { id: 'home' as const, href: '/app', label: t('nav.home'), exact: true },
    {
      id: 'listings' as const,
      href: '/app/listings',
      label: t('nav.listings'),
    },
    { id: 'inbox' as const, href: '/app/inbox', label: t('nav.inbox') },
    { id: 'leads' as const, href: '/app/leads', label: t('nav.leads') },
  ];

  return (
    <nav
      aria-label={t('nav.ariaLabel')}
      // z-50 lets the More sheet/backdrop, rendered inside this nav, outrank
      // the z-40 cookie consent panel on a fresh mobile session.
      // Total height = 60px content + home-indicator safe area. Padding lives
      // inside that calc so tab labels are not crushed on notched phones.
      className="fixed inset-x-0 bottom-0 z-50 flex h-[calc(60px+env(safe-area-inset-bottom))] items-stretch border-t border-white/[0.08] bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
    >
      <MobileTabItems items={items} />
      <MoreButton
        locale={locale}
        label={t('mobileNav.more')}
        sheetLabels={{
          whatsapp: t('nav.whatsapp'),
          videos: t('nav.videos'),
          marketing: t('nav.marketing'),
          agenda: t('nav.agenda'),
          reports: t('nav.reports'),
          availability: t('nav.availability'),
          team: t('nav.team'),
          companyListings: t('nav.companyListings'),
          settings: t('nav.settings'),
          admin: t('accountMenu.admin'),
          language: t('accountMenu.language'),
          cookies: t('accountMenu.cookies'),
          close: t('mobileNav.close'),
        }}
        account={account}
        signOut={signOut}
        isAdmin={isAdmin}
        showTeam={showTeam}
        showCompanyListings={showCompanyListings}
        workspaceSwitcher={workspaceSwitcher}
        notifications={notifications}
      />
    </nav>
  );
}
