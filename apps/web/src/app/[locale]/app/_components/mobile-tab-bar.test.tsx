// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) =>
    ({
      'nav.ariaLabel': 'App navigation',
      'nav.home': 'Home',
      'nav.listings': 'Listings',
      'nav.inbox': 'Inbox',
      'nav.leads': 'Leads',
      'mobileNav.more': 'More',
      'mobileNav.close': 'Close menu',
      'nav.whatsapp': 'WhatsApp',
      'nav.videos': 'Videos',
      'nav.marketing': 'Marketing',
      'nav.agenda': 'Agenda',
      'nav.reports': 'Reports',
      'nav.availability': 'Availability',
      'nav.billing': 'Billing',
      'nav.settings': 'Settings',
      'nav.referrals': 'Referrals',
      'nav.team': 'Team',
      'nav.companyListings': 'Company listings',
      'accountMenu.admin': 'Admin',
      'accountMenu.language': 'Language',
      'accountMenu.cookies': 'Cookie preferences',
    })[key] ?? key,
}));

vi.mock('./locale-switcher', () => ({
  LocaleSwitcher: () => <div data-testid="locale-switcher-inline" />,
}));

vi.mock('@/components/sign-out-button', () => ({
  SignOutButton: async () => <button data-testid="sign-out">Sign out</button>,
}));

vi.mock('@/auth', () => ({
  auth: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  usePathname: () => '/app',
}));

import { MobileTabBar } from './mobile-tab-bar';

afterEach(() => {
  cleanup();
});

describe('MobileTabBar', () => {
  it('keeps the mobile nav layer above the cookie consent panel for its More sheet', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );

    const nav = screen.getByRole('navigation', { name: 'App navigation' });
    expect(nav.className).toContain('z-50');
    expect(nav.className).not.toContain('z-30');
  });

  it('reserves safe-area height so tab labels are not crushed on notched phones', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );
    const nav = screen.getByRole('navigation', { name: 'App navigation' });
    expect(nav.className).toContain(
      'h-[calc(60px+env(safe-area-inset-bottom))]',
    );
    expect(nav.className).toContain('pb-[env(safe-area-inset-bottom)]');
  });

  it('exposes More dialog semantics with labelled/described dialog and 44px touch targets', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.className).toMatch(/min-h-\[44px\]/);
    fireEvent.click(more);
    const dialog = screen.getByRole('dialog', { name: 'More' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    const close = screen.getByRole('button', { name: 'Close menu' });
    expect(close.className).toContain('min-h-11');
  });

  it('includes Marketing in the mobile overflow sheet', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'More' }));

    expect(
      screen.getByRole('link', { name: 'Marketing' }).getAttribute('href'),
    ).toBe('/en/app/marketing');
  });

  it('shows account identity and account actions in More', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: 'https://example.com/ana.jpg',
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );
    const trigger = screen.getByRole('button', { name: 'More' });
    fireEvent.click(trigger);
    expect(screen.getByText('Ana Silva')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Ana Silva' })).toBeTruthy();
    expect(screen.getByText('ana@example.com')).toBeTruthy();
    expect(screen.getByText('Pro plan')).toBeTruthy();
    expect(screen.getByTestId('sign-out')).toBeTruthy();

    const close = screen.getByRole('button', { name: 'Close menu' });
    expect(close.className).toContain('min-h-11');
    fireEvent.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('shows the Team entry in More only when showTeam is set', async () => {
    const account = {
      name: 'Ana Silva',
      email: 'ana@example.com',
      image: null,
      planLabel: 'Pro plan',
      locale: 'en' as const,
    };

    // Solo default: no Team entry (mirrors the desktop sidebar gate).
    const { unmount } = render(await MobileTabBar({ locale: 'en', account }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull();
    unmount();

    // Active member / plan-eligible operator: Team entry links to /app/team.
    render(await MobileTabBar({ locale: 'en', account, showTeam: true }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const team = screen.getByRole('link', { name: 'Team' });
    expect(team.getAttribute('href')).toBe('/en/app/team');
  });

  it('shows the Company listings entry in More only when showCompanyListings is set', async () => {
    const account = {
      name: 'Ana Silva',
      email: 'ana@example.com',
      image: null,
      planLabel: 'Pro plan',
      locale: 'en' as const,
    };

    const { unmount } = render(
      await MobileTabBar({ locale: 'en', account, showTeam: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('link', { name: 'Company listings' })).toBeNull();
    unmount();

    render(
      await MobileTabBar({
        locale: 'en',
        account,
        showTeam: true,
        showCompanyListings: true,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const company = screen.getByRole('link', { name: 'Company listings' });
    expect(company.getAttribute('href')).toBe('/en/app/listings/company');
  });

  it('hides Admin in More for non-admins and shows it for admins', async () => {
    const account = {
      name: 'Ana Silva',
      email: 'ana@example.com',
      image: null,
      planLabel: 'Pro plan',
      locale: 'en' as const,
    };

    const { unmount } = render(await MobileTabBar({ locale: 'en', account }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    unmount();

    render(await MobileTabBar({ locale: 'en', account, isAdmin: true }));
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const admin = screen.getByRole('link', { name: 'Admin' });
    expect(admin.getAttribute('href')).toBe('/en/app/admin');
  });

  it('exposes Reports in More at the desktop destination', async () => {
    render(
      await MobileTabBar({
        locale: 'en',
        account: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const reports = screen.getByRole('link', { name: 'Reports' });
    expect(reports.getAttribute('href')).toBe('/en/app/reports');
  });
});
