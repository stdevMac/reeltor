import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactNode } from 'react';

// layout.tsx is a server component whose dependency graph pulls in next-auth
// (via @/lib/* helpers) which can't resolve under vitest. Stub the heavy
// server-only deps so we can import the module and exercise the pure
// splitBannerMessage helper it exports.
vi.mock('@/lib/ensure-user', () => ({
  ensureUserCached: vi.fn(),
  syncUserLocale: vi.fn(),
}));
vi.mock('@/lib/cached-profile', () => ({ getAgentProfileCached: vi.fn() }));
vi.mock('@/lib/subscription-access', () => ({
  // Own-sub projection for TeamPolicy.canCreate (nav eligibility). Default Solo.
  getSubscriptionAccess: vi.fn(async () => ({
    hasAccess: true,
    plan: 'solo',
    status: 'active',
    billingInterval: 'month',
    accessSource: 'subscription',
  })),
}));
// Team nav eligibility uses TeamPolicy (BILL-01), not getEntitlements.teamSeats.
vi.mock('@/lib/team-policy', () => ({
  resolveTeamPolicyFromAccess: vi.fn(() => ({
    canCreate: false,
    selfServe: false,
    maxMembers: 1,
    ownerSeatIncluded: false,
    interval: 'month',
    seatPriceId: null,
    seatDisplayAmount: null,
    fallback: 'upgrade_pro',
  })),
}));
// The layout resolves access via the team-aware wrapper (members inherit the
// owner's subscription). Stub it directly so we don't pull in @reeltor/db's
// getOrgContext here.
vi.mock('@/lib/team-access', () => ({
  getAppAccess: vi.fn(),
}));
vi.mock('@/lib/credit-display', () => ({
  loadCreditDisplayProjection: vi.fn(),
}));
vi.mock('@/lib/app-gate', () => ({ decideAppGate: vi.fn() }));
vi.mock('@/lib/profile-gate', () => ({ isProfileComplete: vi.fn() }));
vi.mock('@reeltor/storage-notify/r2', () => ({ publicDownload: vi.fn() }));
vi.mock('@reeltor/db', () => ({
  getBalances: vi.fn(),
  // Feature 4 (quota-vs-cap): only invoked for an active org member with a capped
  // kind. getOrgContext is mocked to null below, so the solo path never calls
  // this — the stub just satisfies the module import.
  getMemberSpendThisPeriod: vi.fn(async () => 0),
  // Brokerage chrome: the layout resolves org context + memberships to drive
  // the Team nav section and workspace switcher. Solo defaults (null / empty /
  // no TeamPolicy.canCreate) keep these tests on the pre-teams path.
  getOrgContext: vi.fn(async () => null),
  listMembershipsForUser: vi.fn(async () => []),
  // FIX 7: the personal-mode soft-lockout guard reads the member's personal
  // balances to decide whether to offer the Personal switcher option. Solo
  // default (empty) keeps these tests on the pre-teams path.
  getPersonalBalances: vi.fn(async () => ({
    video: 0,
    message: 0,
    touchup: 0,
    staging: 0,
    voice: 0,
    post: 0,
  })),
  // UX-02 / NOTIF-03: layout loads bell data for shared projections.
  countUnreadNotifications: vi.fn(async () => 0),
  listNotifications: vi.fn(async () => []),
  // tests/_setup.ts cleanup imports { db, users } — provide no-op stubs so
  // the global afterAll cleanup pass doesn't error on this mocked module.
  users: {},
  db: { delete: () => ({ where: () => ({ returning: async () => [] }) }) },
}));
vi.mock('./_components/notifications-bell', () => ({
  NotificationsBell: () => null,
  NotificationsBellProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/navigation', () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(),
  setRequestLocale: vi.fn(),
}));
vi.mock('./_components/sidebar', () => ({ Sidebar: () => null }));
// OrgSwitcher pulls in @/i18n/navigation (next-intl createNavigation), whose
// ESM graph fails to resolve under vitest. The layout only passes it as a prop,
// so stub it here like the other client chrome components.
vi.mock('./_components/org-switcher', () => ({ OrgSwitcher: () => null }));
vi.mock('./_components/locale-switcher', () => ({
  LocaleSwitcher: () => null,
}));
vi.mock('./_components/command-palette', () => ({
  CommandPalette: () => null,
}));
vi.mock('./_components/mobile-tab-bar', () => ({ MobileTabBar: () => null }));
vi.mock('./_components/notifications-bell', () => ({
  NotificationsBell: () => null,
}));
vi.mock('./_components/timezone-sync', () => ({ TimezoneSync: () => null }));
vi.mock('./_components/first-lead-toast', () => ({
  FirstLeadToast: () => null,
}));
vi.mock('./_components/switch-to-personal-button', () => ({
  SwitchToPersonalButton: () => null,
}));
vi.mock('@/components/toast', () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));

import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ensureUserCached } from '@/lib/ensure-user';
import { getAgentProfileCached } from '@/lib/cached-profile';
import { decideAppGate } from '@/lib/app-gate';
import { isProfileComplete } from '@/lib/profile-gate';
import { publicDownload } from '@reeltor/storage-notify/r2';
import LocaleAppLayout, {
  appCommandPaletteItems,
} from './layout';

beforeEach(() => {
  vi.clearAllMocks();
});

function accountSummaries(node: ReactNode): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(accountSummaries);
  if (!isValidElement(node)) return [];

  const props = node.props as Record<string, unknown>;
  const current = [props.accountSummary, props.account].filter(
    (value): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null,
  );
  return [...current, ...accountSummaries(props.children as ReactNode)];
}

async function renderAccountLayout({
  avatarR2Key,
  googleImage = 'https://lh3.googleusercontent.com/google-avatar',
}: {
  avatarR2Key: string | null;
  googleImage?: string | null;
}) {
  vi.mocked(headers).mockResolvedValue({
    get: (key: string) => (key === 'x-pathname' ? '/en/app' : null),
  } as never);
  vi.mocked(ensureUserCached).mockResolvedValue({
    id: 'u1',
    email: 'agent@example.com',
    image: googleImage,
    locale: 'en',
  } as never);
  vi.mocked(getTranslations).mockResolvedValue(
    Object.assign((key: string) => key, { raw: (key: string) => key }) as never,
  );
  vi.mocked(getAgentProfileCached).mockResolvedValue({
    displayName: 'Agent Example',
    avatarR2Key,
  } as never);
  vi.mocked(isProfileComplete).mockReturnValue(true);
  vi.mocked(decideAppGate).mockReturnValue({ redirectTo: null } as never);

  return LocaleAppLayout({
    children: null,
    params: Promise.resolve({ locale: 'en' }),
  });
}

describe('appCommandPaletteItems', () => {
  it('includes Marketing as a first-class app destination', () => {
    const t = (key: string) =>
      ({
        'nav.home': 'Home',
        'nav.listings': 'Listings',
        'listings.newAction': 'New listing',
        'nav.inbox': 'Inbox',
        'nav.leads': 'Leads',
        'nav.whatsapp': 'WhatsApp',
        'nav.videos': 'Videos',
        'nav.marketing': 'Marketing',
        'nav.agenda': 'Agenda',
        'nav.reports': 'Reports',
        'nav.availability': 'Availability',
        'nav.referrals': 'Referrals',
        'nav.billing': 'Billing',
        'nav.settings': 'Settings',
      })[key] ?? key;

    // UX-04: no fake keyboard-chord hints — palette is ⌘K navigation only.
    expect(appCommandPaletteItems('en', t)).toContainEqual({
      id: 'marketing',
      label: 'Marketing',
      href: '/en/app/marketing',
    });
    expect(appCommandPaletteItems('en', t)).toContainEqual({
      id: 'availability',
      label: 'Availability',
      href: '/en/app/availability',
    });
    expect(appCommandPaletteItems('en', t)).toContainEqual({
      id: 'reports',
      label: 'Reports',
      href: '/en/app/reports',
    });
  });
});

describe('LocaleAppLayout account avatar', () => {
  it('prefers the resolved profile avatar for the shared desktop and mobile account summary', async () => {
    vi.mocked(publicDownload).mockResolvedValue('https://media.example.com/avatar.jpg');

    const layout = await renderAccountLayout({ avatarR2Key: 'avatars/u1.jpg' });
    const accounts = accountSummaries(layout);

    expect(publicDownload).toHaveBeenCalledWith('avatars/u1.jpg', 3600);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toBe(accounts[1]);
    expect(accounts.map((account) => account.image)).toEqual([
      'https://media.example.com/avatar.jpg',
      'https://media.example.com/avatar.jpg',
    ]);
    expect(accounts.map((account) => account.fallbackImage)).toEqual([
      'https://lh3.googleusercontent.com/google-avatar',
      'https://lh3.googleusercontent.com/google-avatar',
    ]);
  });

  it('falls back to the Google avatar when profile avatar resolution returns null', async () => {
    vi.mocked(publicDownload).mockResolvedValue(null as never);

    const layout = await renderAccountLayout({ avatarR2Key: 'avatars/u1.jpg' });

    expect(accountSummaries(layout).map((account) => account.image)).toEqual([
      'https://lh3.googleusercontent.com/google-avatar',
      'https://lh3.googleusercontent.com/google-avatar',
    ]);
  });

  it('keeps the Google avatar when profile avatar resolution throws', async () => {
    vi.mocked(publicDownload).mockRejectedValue(new Error('R2 unavailable'));

    const layout = await renderAccountLayout({ avatarR2Key: 'avatars/u1.jpg' });

    expect(accountSummaries(layout).map((account) => account.image)).toEqual([
      'https://lh3.googleusercontent.com/google-avatar',
      'https://lh3.googleusercontent.com/google-avatar',
    ]);
  });

  it('uses null without resolving R2 when neither profile nor Google avatar exists', async () => {
    const layout = await renderAccountLayout({
      avatarR2Key: null,
      googleImage: null,
    });

    expect(publicDownload).not.toHaveBeenCalled();
    expect(accountSummaries(layout).map((account) => account.image)).toEqual([
      null,
      null,
    ]);
  });
});

describe('LocaleAppLayout mobile Company listings threading (C1)', () => {
  // Walk the returned element tree collecting props of every node matching a
  // predicate. MobileTabBar/Sidebar are mocked to () => null, but their ELEMENT
  // props survive in the tree, so we can assert what the layout passes them.
  function collectProps(
    node: ReactNode,
    predicate: (p: Record<string, unknown>) => boolean,
  ): Record<string, unknown>[] {
    if (Array.isArray(node)) return node.flatMap((n) => collectProps(n, predicate));
    if (!isValidElement(node)) return [];
    const props = node.props as Record<string, unknown>;
    const here = predicate(props) ? [props] : [];
    return [...here, ...collectProps(props.children as ReactNode, predicate)];
  }

  it('passes the same showCompanyListings to the main-shell MobileTabBar as the desktop Sidebar', async () => {
    // Regression guard for the wiring slip where the main-shell MobileTabBar
    // omitted showCompanyListings (defaulting it to false) while the desktop
    // Sidebar received it — leaving managers/viewers with no way to reach
    // Company listings on a phone. The desktop Sidebar (never buggy) and the
    // main-shell MobileTabBar must always receive the SAME computed value; if
    // the tab-bar prop is dropped again it becomes undefined and this fails.
    const layout = await renderAccountLayout({
      avatarR2Key: null,
      googleImage: null,
    });

    // Sidebar: has accountSummary; MobileTabBar: has account + showTeam.
    const sidebars = collectProps(
      layout,
      (p) => 'accountSummary' in p && 'showCompanyListings' in p,
    );
    const tabBars = collectProps(
      layout,
      (p) => 'account' in p && 'showTeam' in p,
    );

    expect(sidebars).toHaveLength(1);
    expect(tabBars).toHaveLength(1);
    // Both defined (not undefined) and equal — catches the dropped-prop slip.
    expect(typeof tabBars[0].showCompanyListings).toBe('boolean');
    expect(tabBars[0].showCompanyListings).toBe(sidebars[0].showCompanyListings);
  });

  it('passes workspaceSwitcher and notifications into the main-shell MobileTabBar', async () => {
    const layout = await renderAccountLayout({
      avatarR2Key: null,
      googleImage: null,
    });
    const tabBars = collectProps(
      layout,
      (p) => 'account' in p && 'showTeam' in p,
    );
    expect(tabBars).toHaveLength(1);
    expect('workspaceSwitcher' in tabBars[0]).toBe(true);
    expect('notifications' in tabBars[0]).toBe(true);
  });
});

describe('LocaleAppLayout admin guard', () => {
  it('leaves by full page load when a client navigation hits the onboarding gate', async () => {
    // redirect() here loops forever: the interview page shares this layout.
    const render = async (accept: string | null) => {
      await renderAccountLayout({ avatarR2Key: null });
      vi.mocked(headers).mockResolvedValue({
        get: (key: string) =>
          key === 'x-pathname' ? '/en/app' : key === 'accept' ? accept : null,
      } as never);
      vi.mocked(decideAppGate).mockReturnValue({
        redirectTo: '/app/onboarding/interview',
      } as never);
      return LocaleAppLayout({
        children: null,
        params: Promise.resolve({ locale: 'en' }),
      });
    };
    vi.mocked(redirect).mockImplementation(() => {
      throw new Error('NEXT_REDIRECT');
    });

    const soft = (await render('*/*')) as { props: { href: string } };
    expect(soft.props.href).toBe('/en/app/onboarding/interview');
    expect(redirect).not.toHaveBeenCalled();

    await expect(render('text/html,application/xhtml+xml')).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/en/app/onboarding/interview');
  });

  it('throws notFound for non-admin /app/admin before rendering the app shell', async () => {
    vi.mocked(headers).mockResolvedValue({
      get: (key: string) => (key === 'x-pathname' ? '/en/app/admin' : null),
    } as never);
    vi.mocked(ensureUserCached).mockResolvedValue({
      id: 'u1',
      email: 'agent@example.com',
      locale: 'en',
    } as never);
    vi.mocked(getTranslations).mockResolvedValue(
      Object.assign((key: string) => key, { raw: (key: string) => key }) as never,
    );
    vi.mocked(getAgentProfileCached).mockResolvedValue({} as never);
    vi.mocked(isProfileComplete).mockReturnValue(true);
    vi.mocked(decideAppGate).mockReturnValue({ redirectTo: null } as never);
    vi.mocked(notFound).mockImplementation(() => {
      throw new Error('notFound');
    });

    await expect(
      LocaleAppLayout({
        children: null,
        params: Promise.resolve({ locale: 'en' }),
      }),
    ).rejects.toThrow('notFound');
  });
});
