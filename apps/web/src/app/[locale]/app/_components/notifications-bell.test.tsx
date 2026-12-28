// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { markNotificationsReadAction, pathnameState } = vi.hoisted(() => ({
  markNotificationsReadAction: vi.fn(),
  pathnameState: { value: '/app' },
}));

vi.mock('./notifications-bell.actions', () => ({
  markNotificationsReadAction,
}));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => pathnameState.value,
}));

import {
  NotificationsBell,
  NotificationsBellProvider,
  computeNotificationPanelGeometry,
  geometriesEqual,
  LG_BREAKPOINT_PX,
  type BellNotification,
  type NotificationsBellLabels,
} from './notifications-bell';

const LABELS: NotificationsBellLabels = {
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
  leadUnclaimed: 'A lead assigned to your team was not claimed in time.',
  leadAssigned: 'A new buyer was passed to you. Open Leads to answer.',
  leadDormantWarning: 'A quiet lead is about to sleep. Follow up soon.',
  leadMatchesListing: '{count} leads in your bank match this listing.',
  kindVideo: 'video',
  kindMessage: 'message',
  kindTouchup: 'touch-up',
};

const UNREAD: BellNotification[] = [
  {
    id: 'n1',
    kind: 'member_joined',
    data: { name: 'Ana' },
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    read: false,
  },
  {
    id: 'n2',
    kind: 'cap_reached',
    data: { name: 'Luis', kind: 'video' },
    createdAt: new Date(Date.now() - 120_000).toISOString(),
    read: false,
  },
  {
    id: 'n3',
    kind: 'member_left',
    data: { name: 'Mia' },
    createdAt: new Date(Date.now() - 180_000).toISOString(),
    read: true,
  },
];

function mockTriggerRect(
  trigger: HTMLElement,
  rect: Partial<DOMRect> & { top: number; left: number },
) {
  const width = rect.width ?? 36;
  const height = rect.height ?? 36;
  const full: DOMRect = {
    x: rect.left,
    y: rect.top,
    top: rect.top,
    left: rect.left,
    width,
    height,
    right: rect.right ?? rect.left + width,
    bottom: rect.bottom ?? rect.top + height,
    toJSON() {
      return this;
    },
  };
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(full);
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: height,
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.clearAllMocks();
  pathnameState.value = '/app';
  setViewport(1280, 800);
});

describe('computeNotificationPanelGeometry', () => {
  it('opens below a top-mounted desktop header trigger', () => {
    const geo = computeNotificationPanelGeometry(
      {
        top: 12,
        bottom: 48,
        left: 200,
        right: 236,
        width: 36,
        height: 36,
        x: 200,
        y: 12,
        toJSON() {
          return this;
        },
      },
      { width: 1280, height: 800 },
    );
    expect(geo.placement).toBe('below');
    expect(geo.top).toBeGreaterThanOrEqual(48);
    expect(geo.left + 288).toBeLessThanOrEqual(1280);
    expect(geo.left).toBeGreaterThanOrEqual(0);
    expect(geo.top + geo.maxHeight).toBeLessThanOrEqual(800);
  });

  it('opens above a bottom-near trigger when below cannot fit', () => {
    const geo = computeNotificationPanelGeometry(
      {
        top: 740,
        bottom: 776,
        left: 100,
        right: 136,
        width: 36,
        height: 36,
        x: 100,
        y: 740,
        toJSON() {
          return this;
        },
      },
      { width: 390, height: 800 },
    );
    expect(geo.placement).toBe('above');
    expect(geo.top).toBeGreaterThanOrEqual(0);
    expect(geo.top + geo.maxHeight).toBeLessThanOrEqual(740);
  });

  it.each([320, 360, 390] as const)(
    'keeps the panel fully inside a %spx-wide phone viewport',
    (width) => {
      const geo = computeNotificationPanelGeometry(
        {
          top: 16,
          bottom: 52,
          left: width - 48,
          right: width - 12,
          width: 36,
          height: 36,
          x: width - 48,
          y: 16,
          toJSON() {
            return this;
          },
        },
        { width, height: 700 },
      );
      expect(geo.left).toBeGreaterThanOrEqual(0);
      expect(geo.left + 288).toBeLessThanOrEqual(width);
      expect(geo.top).toBeGreaterThanOrEqual(0);
      expect(geo.top + geo.maxHeight).toBeLessThanOrEqual(700);
    },
  );
});

describe('NotificationsBell (NOTIF-03)', () => {
  it('exposes an accessible name that includes the unread count', () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={3}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    expect(
      screen.getByRole('button', { name: /notifications.*3/i }),
    ).toBeTruthy();
  });

  it('omits the count from the accessible name when everything is read', () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={0}
        notifications={UNREAD.map((n) => ({ ...n, read: true }))}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /^notifications$/i });
    expect(trigger.getAttribute('aria-label')).toBe('Notifications');
  });

  it('opens the panel with keyboard-friendly dialog semantics and closes on Escape', async () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: /notifications/i });
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(dialog.getAttribute('data-modal')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('provides a localized 44px close control and operable desktop backdrop', async () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);

    const portal = screen.getByTestId('notifications-modal-portal');
    const backdrop = screen.getByTestId('notifications-modal-backdrop');
    const close = screen.getByRole('button', {
      name: 'Close notifications',
    });
    expect(portal.parentElement).toBe(document.body);
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');
    expect(close.className).toContain('min-h-11');
    expect(close.className).toContain('min-w-11');

    fireEvent.click(close);
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });

    fireEvent.click(trigger);
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId('notifications-modal-backdrop'));
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
  });

  it('closes on pathname changes without restoring focus into the previous route', async () => {
    const bell = () => (
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />
    );
    const view = render(bell());
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    const focusTrigger = vi.spyOn(trigger, 'focus');
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();

    pathnameState.value = '/app/videos';
    view.rerender(bell());
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
    expect(focusTrigger).not.toHaveBeenCalled();
  });

  it('gives every notification action a 44px minimum touch target', () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    expect(trigger.className).toContain('min-h-11');
    expect(trigger.className).toContain('min-w-11');

    mockTriggerRect(trigger, { top: 12, left: 200, width: 44, height: 44 });
    fireEvent.click(trigger);
    const markRead = screen.getByRole('button', { name: /mark all read/i });
    expect(markRead.className).toContain('min-h-11');
    expect(markRead.className).toContain('min-w-11');
  });

  it('applies inert/aria-hidden isolation to body siblings while the modal is open', async () => {
    const sibling = document.createElement('div');
    sibling.setAttribute('data-testid', 'page-main');
    sibling.textContent = 'main';
    document.body.appendChild(sibling);

    try {
      render(
        <NotificationsBell
          locale="en"
          unreadCount={2}
          notifications={UNREAD}
          labels={LABELS}
        />,
      );
      const trigger = screen.getByRole('button', { name: /notifications.*2/i });
      mockTriggerRect(trigger, { top: 12, left: 200 });
      fireEvent.click(trigger);
      await waitFor(() => {
        expect(screen.getByTestId('notifications-panel')).toBeTruthy();
      });
      expect(sibling.hasAttribute('inert')).toBe(true);
      expect(sibling.getAttribute('aria-hidden')).toBe('true');

      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByTestId('notifications-panel')).toBeNull();
      });
      expect(sibling.hasAttribute('inert')).toBe(false);
      expect(sibling.hasAttribute('aria-hidden')).toBe(false);
    } finally {
      sibling.remove();
    }
  });

  it('traps Tab inside the desktop modal dialog', async () => {
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    const panel = await waitFor(() =>
      screen.getByTestId('notifications-panel'),
    );
    const markRead = screen.getByRole('button', { name: /mark all read/i });
    const close = screen.getByRole('button', { name: 'Close notifications' });
    await waitFor(() => {
      expect(document.activeElement).toBe(markRead);
    });

    close.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(markRead);
    markRead.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it('does not re-steal focus when geometry recomputes while open', async () => {
    // Stub matchMedia so a resize event cannot trip the lg chrome-close path.
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        media: `(min-width: ${LG_BREAKPOINT_PX}px)`,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => true,
      })),
    );

    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    const panel = await waitFor(() =>
      screen.getByTestId('notifications-panel'),
    );
    const markRead = within(panel).getByRole('button', {
      name: /mark all read/i,
    });
    // Ensure focus is inside the panel once (move if environment delayed it).
    await waitFor(() => {
      if (!panel.contains(document.activeElement)) {
        markRead.focus();
      }
      expect(panel.contains(document.activeElement)).toBe(true);
    });
    const focused = document.activeElement;

    // Geometry recompute with unchanged trigger rect must keep focus stable.
    fireEvent(window, new Event('resize'));
    fireEvent(window, new Event('scroll'));
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();
    expect(document.activeElement).toBe(focused);
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it('closes the panel when chrome crosses the lg breakpoint', async () => {
    const listeners: Array<(ev?: MediaQueryListEvent) => void> = [];
    const mq = {
      matches: false,
      media: `(min-width: ${LG_BREAKPOINT_PX}px)`,
      addEventListener: (
        _type: string,
        listener: (ev?: MediaQueryListEvent) => void,
      ) => {
        listeners.push(listener);
      },
      removeEventListener: (
        _type: string,
        listener: (ev?: MediaQueryListEvent) => void,
      ) => {
        const idx = listeners.indexOf(listener);
        if (idx >= 0) listeners.splice(idx, 1);
      },
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => mq),
    );

    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();

    for (const listener of [...listeners]) {
      listener({ matches: true } as MediaQueryListEvent);
    }
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
  });

  it('portals the panel to document.body so overflow containers cannot clip it', () => {
    const host = document.createElement('div');
    host.style.overflow = 'hidden';
    host.style.height = '48px';
    host.style.width = '240px';
    document.body.appendChild(host);

    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
      { container: host },
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 180 });
    fireEvent.click(trigger);

    const panel = screen.getByTestId('notifications-panel');
    expect(
      panel.closest('[data-testid="notifications-modal-portal"]')
        ?.parentElement,
    ).toBe(document.body);
    expect(host.contains(panel)).toBe(false);
    expect(panel.className).toMatch(/fixed/);
    expect(panel.getAttribute('data-placement')).toBe('below');

    host.remove();
  });

  it('optimistically marks all read, restores on failure, and exposes role=alert', async () => {
    markNotificationsReadAction.mockResolvedValue({
      ok: false,
      error: 'mark_failed',
    });
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );

    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));

    // Optimistic: badge count disappears. Trigger may be inert while panel open.
    await waitFor(() => {
      expect(
        screen
          .getByTestId('notifications-bell-trigger')
          .getAttribute('aria-label'),
      ).toBe('Notifications');
    });

    // Failure restores unread state and announces the error
    await waitFor(() => {
      expect(
        screen
          .getByTestId('notifications-bell-trigger')
          .getAttribute('aria-label'),
      ).toMatch(/notifications.*2/i);
    });
    expect(screen.getByRole('alert').textContent).toMatch(
      /could not mark notifications/i,
    );
  });

  it('keeps a long list scrollable below the header and error in a short viewport', async () => {
    setViewport(390, 180);
    markNotificationsReadAction.mockResolvedValue({
      ok: false,
      error: 'mark_failed',
    });
    const manyNotifications: BellNotification[] = Array.from(
      { length: 20 },
      (_, index) => ({
        id: `many-${index}`,
        kind: 'member_joined',
        data: { name: `Agent ${index}` },
        createdAt: new Date(Date.now() - index * 60_000).toISOString(),
        read: false,
      }),
    );
    render(
      <NotificationsBell
        locale="en"
        unreadCount={manyNotifications.length}
        notifications={manyNotifications}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*20/i });
    mockTriggerRect(trigger, { top: 8, left: 338, width: 44, height: 44 });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const panel = screen.getByTestId('notifications-panel');
    const list = screen.getByTestId('notifications-list');
    expect(Number.parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(164);
    expect(panel.className).toContain('flex-col');
    expect(list.className).toContain('min-h-0');
    expect(list.className).toContain('flex-1');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.style.maxHeight).toBe('');
    expect(within(list).getByText(/Agent 19 joined your team/)).toBeTruthy();
  });

  it('keeps the optimistic clear when the action succeeds', async () => {
    markNotificationsReadAction.mockResolvedValue({ ok: true });
    render(
      <NotificationsBell
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      />,
    );
    const trigger = screen.getByRole('button', { name: /notifications.*2/i });
    mockTriggerRect(trigger, { top: 12, left: 200 });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    await waitFor(() => {
      expect(
        screen
          .getByTestId('notifications-bell-trigger')
          .getAttribute('aria-label'),
      ).toBe('Notifications');
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('NotificationsBellProvider (canonical read state)', () => {
  it('shares optimistic unread state across dual mounted bells', async () => {
    markNotificationsReadAction.mockResolvedValue({ ok: true });
    render(
      <NotificationsBellProvider
        locale="en"
        unreadCount={2}
        notifications={UNREAD}
        labels={LABELS}
      >
        <div data-testid="desktop-bell">
          <NotificationsBell
            locale="en"
            unreadCount={2}
            notifications={UNREAD}
            labels={LABELS}
          />
        </div>
        <div data-testid="mobile-bell">
          <NotificationsBell
            locale="en"
            unreadCount={2}
            notifications={UNREAD}
            labels={LABELS}
          />
        </div>
      </NotificationsBellProvider>,
    );

    const triggers = screen.getAllByTestId('notifications-bell-trigger');
    expect(triggers).toHaveLength(2);
    expect(
      triggers.every((t) =>
        /notifications.*2/i.test(t.getAttribute('aria-label') || ''),
      ),
    ).toBe(true);
    mockTriggerRect(triggers[0]!, { top: 12, left: 200 });
    fireEvent.click(triggers[0]!);
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));

    await waitFor(() => {
      const after = screen.getAllByTestId('notifications-bell-trigger');
      expect(after).toHaveLength(2);
      expect(
        after.every((t) => t.getAttribute('aria-label') === 'Notifications'),
      ).toBe(true);
    });
    expect(markNotificationsReadAction).toHaveBeenCalledTimes(1);
  });
});

describe('geometry helpers', () => {
  it('geometriesEqual is identity-safe for focus stability', () => {
    const a = {
      top: 10,
      left: 20,
      maxHeight: 200,
      placement: 'below' as const,
    };
    expect(geometriesEqual(a, { ...a })).toBe(true);
    expect(geometriesEqual(a, { ...a, top: 11 })).toBe(false);
    expect(geometriesEqual(null, null)).toBe(true);
    expect(geometriesEqual(a, null)).toBe(false);
  });

  it('respects safe-area padding when clamping into the viewport', () => {
    const geo = computeNotificationPanelGeometry(
      {
        top: 12,
        bottom: 48,
        left: 300,
        right: 336,
        width: 36,
        height: 36,
        x: 300,
        y: 12,
        toJSON() {
          return this;
        },
      },
      {
        width: 390,
        height: 700,
        safeTop: 44,
        safeRight: 0,
        safeBottom: 34,
        safeLeft: 0,
      },
    );
    // 8px pad + 44px notch
    expect(geo.top).toBeGreaterThanOrEqual(52);
    expect(geo.top + geo.maxHeight).toBeLessThanOrEqual(700 - 8 - 34);
    expect(geo.left).toBeGreaterThanOrEqual(8);
    expect(geo.left + 288).toBeLessThanOrEqual(390 - 8);
  });

  it('never overflows a short visual viewport after safe-area padding', () => {
    const geo = computeNotificationPanelGeometry(
      {
        top: 52,
        bottom: 96,
        left: 300,
        right: 344,
        width: 44,
        height: 44,
        x: 300,
        y: 52,
        toJSON() {
          return this;
        },
      },
      {
        width: 390,
        height: 150,
        safeTop: 20,
        safeRight: 0,
        safeBottom: 20,
        safeLeft: 0,
      },
    );

    expect(geo.top).toBeGreaterThanOrEqual(28);
    expect(geo.maxHeight).toBeGreaterThan(0);
    expect(geo.top + geo.maxHeight).toBeLessThanOrEqual(122);
  });
});
