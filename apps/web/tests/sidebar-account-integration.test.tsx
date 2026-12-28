// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/auth', () => ({ signOut: vi.fn() }));
vi.mock('next/image', () => ({
  default: ({ alt, ...props }: React.ComponentProps<'img'>) => <img alt={alt} {...props} />,
}));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/app/listings',
  useRouter: () => ({ replace: vi.fn() }),
  Link: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={String(href)} {...rest}>{children}</a>
  ),
}));

const copy: Record<string, string> = {
  'nav.ariaLabel': 'Primary',
  'common.brand': 'Realtor',
  'nav.sectionPrimary': 'Workspace',
  'nav.sectionStudio': 'Studio',
  'nav.sectionSetup': 'Setup',
  'nav.sectionAccount': 'Account',
  'nav.sectionTeam': 'Team',
  'nav.home': 'Home',
  'nav.listings': 'Properties',
  'nav.inbox': 'Inbox',
  'nav.agenda': 'Agenda',
  'nav.reports': 'Reports',
  'nav.leads': 'Contacts',
  'nav.whatsapp': 'WhatsApp',
  'nav.videos': 'Videos',
  'nav.marketing': 'Marketing',
  'nav.availability': 'Availability',
  'nav.referrals': 'Referrals',
  'nav.team': 'Team',
  'nav.billing': 'Billing',
  'nav.settings': 'Settings',
  'nav.incompleteBadge': 'Incomplete',
  'nav.expandLabel': 'Expand sidebar',
  'nav.collapseLabel': 'Collapse sidebar',
  'nav.creditsTitle': 'Credits',
  'nav.creditMessages': 'AI replies',
  'nav.creditVideos': 'Videos',
  'nav.creditTouchups': 'Photo edits',
  'nav.creditPosts': 'Posts',
  'nav.creditCapHint': 'Limited by your cap',
  'nav.teamPool': 'Team pool',
  'nav.companyListings': 'Company listings',
  'notifications.title': 'Notifications',
  'notifications.empty': "You're all caught up.",
  'notifications.markRead': 'Mark all read',
  'notifications.markReadError': 'Could not mark notifications as read.',
  'notifications.close': 'Close notifications',
  'notifications.memberJoined': '{name} joined your team.',
  'notifications.memberLeft': '{name} left your team.',
  'notifications.capReached': '{name} hit their {kind} limit this month.',
  'notifications.billingDisputeOpened':
    'A payment dispute was opened on your subscription. Your access may be affected. Check your billing page.',
  'notifications.leadUnclaimed':
    'A lead assigned to your team was not claimed in time.',
  'notifications.leadAssigned': 'A new buyer was passed to you. Open Leads to answer.',
  'notifications.leadDormantWarning':
    'A quiet lead is about to sleep. Follow up soon.',
  'notifications.leadMatchesListing':
    '{count} leads in your bank match this listing.',
  'notifications.kindVideo': 'video',
  'notifications.kindMessage': 'message',
  'notifications.kindTouchup': 'touch-up',
  'accountMenu.trigger': 'Open account menu',
  'accountMenu.settings': 'Profile and settings',
  'accountMenu.admin': 'Admin',
  'accountMenu.language': 'Language',
  'accountMenu.cookies': 'Cookie preferences',
  'localeSwitcher.fullLabel.en': 'English',
  'localeSwitcher.fullLabel.es-AR': 'Español (AR)',
  'localeSwitcher.fullLabel.pt-BR': 'Português (BR)',
};

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace?: string }) => {
    // Sidebar loads notification *templates* via t() (placeholders filled client-side).
    const t = (key: string) => {
      if (namespace === 'common' && key === 'signOut') return 'Sign out';
      const value = copy[key];
      if (!value) throw new Error(`Missing test translation: ${key}`);
      return value;
    };
    t.raw = (key: string) => {
      if (namespace === 'common' && key === 'signOut') return 'Sign out';
      const value = copy[key];
      if (!value) throw new Error(`Missing test translation: ${key}`);
      return value;
    };
    return t;
  },
}));

import { Sidebar } from '../src/app/[locale]/app/_components/sidebar';

afterEach(cleanup);

describe('Sidebar account integration', () => {
  it('uses one account surface and keeps legacy locale/sign-out footer controls absent', async () => {
    render(await Sidebar({
      locale: 'en',
      profileComplete: true,
      accountSummary: {
        name: 'Ana Silva',
        email: 'ana@example.com',
        image: null,
        planLabel: 'Pro plan',
        locale: 'en',
      },
    }));

    expect(screen.getAllByTestId('account-surface')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Open account menu' })).toHaveLength(1);
    expect(screen.getByTestId('account-avatar').textContent).toBe('AS');
    expect(screen.queryByRole('button', { name: 'Change language' })).toBeNull();
    expect(screen.queryByTestId('sign-out')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    const menu = screen.getByRole('menu');
    const signOut = screen.getByTestId('sign-out');
    expect(menu.contains(signOut)).toBe(true);
    expect(signOut.getAttribute('type')).toBe('submit');
    expect(signOut.closest('form')).not.toBeNull();
    expect(screen.getAllByTestId('sign-out')).toHaveLength(1);
  });
});
