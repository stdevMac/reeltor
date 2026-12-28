// @vitest-environment happy-dom
/**
 * GUARD: the bell allow-list in @reeltor/db must be EXACTLY the set of kinds
 * the bell can actually render.
 *
 * `listNotifications` / `countUnreadNotifications` return only
 * BELL_NOTIFICATION_KINDS. That allow-list has two silent failure modes, and
 * this test makes both loud:
 *   - a ledger-only kind (renewal_notice) enrolled by mistake would render a
 *     BLANK row and inflate the unread badge forever;
 *   - a new bell kind that forgets to enroll would simply never appear.
 *
 * So: for EVERY kind in the vocabulary, rendering it in the panel must produce
 * a non-empty line if and only if it is on the allow-list.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BELL_NOTIFICATION_KINDS,
  NOTIFICATION_KINDS,
} from '@reeltor/db';

vi.mock('@/app/[locale]/app/_components/notifications-bell.actions', () => ({
  markNotificationsReadAction: vi.fn(),
}));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/app',
}));

import {
  NotificationsBell,
  type BellNotification,
  type NotificationsBellLabels,
} from '@/app/[locale]/app/_components/notifications-bell';

// Distinctive strings so an accidentally-empty template cannot pass by
// matching some other chrome text.
const LABELS: NotificationsBellLabels = {
  title: 'Notifications',
  empty: 'All caught up.',
  close: 'Close notifications',
  markRead: 'Mark all read',
  markReadError: 'Could not mark notifications as read.',
  memberJoined: '{name} joined your team.',
  memberLeft: '{name} left your team.',
  capReached: '{name} hit their {kind} limit this month.',
  billingDisputeOpened: 'A payment dispute was opened on your subscription.',
  leadUnclaimed: 'A lead assigned to your team was not claimed in time.',
  leadAssigned: 'A new buyer was passed to you. Open Leads to answer.',
  leadDormantWarning: 'A quiet lead is about to sleep. Follow up soon.',
  leadMatchesListing: '{count} leads in your bank match this listing.',
  kindVideo: 'video',
  kindMessage: 'message',
  kindTouchup: 'touch-up',
};

/** Render the panel with a single row of `kind` and return its rendered line. */
function renderedLineFor(kind: string): string {
  const row = {
    id: 'n1',
    kind,
    data: { name: 'Ana', kind: 'video' },
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    read: false,
  } as unknown as BellNotification;
  render(
    <NotificationsBell
      locale="en"
      unreadCount={1}
      notifications={[row]}
      labels={LABELS}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Notifications/i }));
  const list = screen.getByTestId('notifications-list');
  const [item] = within(list).getAllByRole('listitem');
  return (item?.textContent ?? '').trim();
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('bell allow-list matches what the bell can render', () => {
  it.each(NOTIFICATION_KINDS)(
    'kind %s renders a line only when it is allow-listed',
    (kind) => {
      const line = renderedLineFor(kind);
      const allowListed = (BELL_NOTIFICATION_KINDS as readonly string[]).includes(
        kind,
      );
      // The row always renders its relative timestamp, so compare against the
      // message portion by stripping the time suffix the component appends.
      const hasMessage = line.replace(/1 minute ago|now/gi, '').trim().length > 0;
      expect(
        hasMessage,
        allowListed
          ? `${kind} is on BELL_NOTIFICATION_KINDS but renders no message. Add its template to messageFor + the labels, or move it to LEDGER_NOTIFICATION_KINDS.`
          : `${kind} renders a bell message but is NOT on BELL_NOTIFICATION_KINDS, so users will never see it. Enroll it in the allow-list.`,
      ).toBe(allowListed);
    },
  );
});
