// @vitest-environment happy-dom
/**
 * NOTIF-01 / NOTIF-02 (partial): server sidebar must pass raw ICU templates
 * (no FORMATTING_ERROR), and the client bell must map video/message/touchup
 * enums to localized labels before filling {kind}.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/auth', () => ({ signOut: vi.fn() }));
vi.mock('next/image', () => ({
  default: ({ alt, ...props }: React.ComponentProps<'img'>) => (
    <img alt={alt} {...props} />
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/app/listings',
  useRouter: () => ({ replace: vi.fn() }),
  Link: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={String(href)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./notifications-bell.actions', () => ({
  markNotificationsReadAction: vi.fn(),
}));
vi.mock(
  '../src/app/[locale]/app/_components/notifications-bell.actions',
  () => ({
    markNotificationsReadAction: vi.fn(),
  }),
);

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: vi.fn(async () => ({
    productName: 'Realtor',
    companyName: null,
    legalEntity: null,
    logoUrl: null,
    brandColor: null,
    supportEmail: null,
    securityEmail: null,
    legalTermsUrl: null,
    legalPrivacyUrl: null,
    primaryAgent: null,
    appUrl: 'http://localhost:3000',
    registrationMode: 'invite' as const,
    needsSetup: false,
    authProviders: { credentials: true as const, google: false, email: false },
    captcha: { provider: 'none' as const },
    capabilities: {
      ai: false,
      videoEngine: 'slideshow' as const,
      tts: 'none' as const,
      messaging: { web: true as const, telegram: false, whatsapp: 'disabled' as const },
    },
  })),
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
  'nav.team': 'Team',
  'nav.settings': 'Settings',
  'nav.incompleteBadge': 'Incomplete',
  'nav.expandLabel': 'Expand sidebar',
  'nav.collapseLabel': 'Collapse sidebar',
  'nav.companyListings': 'Company listings',
  'notifications.title': 'Notifications',
  'notifications.empty': "You're all caught up.",
  'notifications.close': 'Close notifications',
  'notifications.markRead': 'Mark all read',
  'notifications.markReadError': 'Could not mark notifications as read.',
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
  'localeSwitcher.fullLabel.en': 'English',
  'localeSwitcher.fullLabel.es-AR': 'Español (AR)',
  'localeSwitcher.fullLabel.pt-BR': 'Português (BR)',
};

const formattingErrors: string[] = [];

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace?: string }) => {
    const t = (key: string, values?: Record<string, unknown>) => {
      if (namespace === 'common' && key === 'signOut') return 'Sign out';
      const value = copy[key];
      if (!value) throw new Error(`Missing test translation: ${key}`);
      const needs = value.match(/\{[a-zA-Z]+\}/g);
      if (needs && !values) {
        const msg = `FORMATTING_ERROR: ${key} missing values`;
        formattingErrors.push(msg);
        throw new Error(msg);
      }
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
import {
  NotificationsBell,
  type NotificationsBellLabels,
} from '../src/app/[locale]/app/_components/notifications-bell';

afterEach(() => {
  cleanup();
  formattingErrors.length = 0;
});

const baseLabels: NotificationsBellLabels = {
  title: 'Notifications',
  empty: "You're all caught up.",
  close: 'Close notifications',
  markRead: 'Mark all read',
  markReadError: 'Could not mark notifications as read.',
  memberJoined: '{name} joined your team.',
  memberLeft: '{name} left your team.',
  capReached: '{name} hit their {kind} limit this month.',
  billingDisputeOpened:
    'A payment dispute was opened on your subscription. Your access may be affected. Check your billing page.',
  kindVideo: 'video',
  kindMessage: 'message',
  leadUnclaimed: 'Unclaimed lead',
  leadAssigned: 'A new buyer was passed to you. Open Leads to answer.',
  leadDormantWarning: 'Lead going quiet',
  leadMatchesListing: 'New matches',
  kindTouchup: 'touch-up',
};

describe('notification formatting (NOTIF-01)', () => {
  it('passes raw ICU templates from the server sidebar without FORMATTING_ERROR', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      await Sidebar({
        locale: 'en',
        profileComplete: true,
        accountSummary: {
          name: 'Ana Silva',
          email: 'ana@example.com',
          image: null,
          planLabel: 'Pro plan',
          locale: 'en',
        },
        notifications: [
          {
            id: 'n1',
            kind: 'cap_reached',
            data: { name: 'Ana', kind: 'video' },
            createdAt: new Date().toISOString(),
            read: false,
          },
        ],
        unreadCount: 1,
      }),
    );

    expect(formattingErrors).toEqual([]);
    expect(errSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('FORMATTING_ERROR'),
    );
    errSpy.mockRestore();

    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(
      screen.getAllByText('Ana hit their video limit this month.').length,
    ).toBeGreaterThan(0);
  });
});

describe('cap kind localization (NOTIF-02)', () => {
  it('maps video/message/touchup enums to localized labels', () => {
    const esLabels: NotificationsBellLabels = {
      ...baseLabels,
      capReached: '{name} llegó a su límite de {kind} este mes.',
      kindVideo: 'video',
      kindMessage: 'mensajes',
      leadUnclaimed: 'Lead sin reclamar',
      leadDormantWarning: 'Lead en silencio',
      leadMatchesListing: 'Nuevos matches',
      kindTouchup: 'retoque',
    };
    render(
      <NotificationsBell
        locale="es-AR"
        unreadCount={3}
        labels={esLabels}
        notifications={[
          {
            id: 'v',
            kind: 'cap_reached',
            data: { name: 'Ana', kind: 'video' },
            createdAt: new Date().toISOString(),
            read: false,
          },
          {
            id: 'm',
            kind: 'cap_reached',
            data: { name: 'Ana', kind: 'message' },
            createdAt: new Date().toISOString(),
            read: false,
          },
          {
            id: 't',
            kind: 'cap_reached',
            data: { name: 'Ana', kind: 'touchup' },
            createdAt: new Date().toISOString(),
            read: false,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(
      screen.getByText('Ana llegó a su límite de video este mes.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Ana llegó a su límite de mensajes este mes.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Ana llegó a su límite de retoque este mes.'),
    ).toBeTruthy();
  });
});

describe('billing dispute notification', () => {
  it('renders a non-blank line for billing_dispute_opened', () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={1}
        labels={baseLabels}
        notifications={[
          {
            id: 'd1',
            kind: 'billing_dispute_opened',
            // The stored payload carries dispute internals; none of it is
            // rendered, so the row must still read as a complete sentence.
            data: {},
            createdAt: new Date().toISOString(),
            read: false,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    expect(
      screen.getAllByText(baseLabels.billingDisputeOpened).length,
    ).toBeGreaterThan(0);
  });
});
