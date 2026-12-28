// @vitest-environment happy-dom
/**
 * UX-02 / NOTIF-03: workspace switcher + notification parity across
 * expanded desktop, collapsed desktop rail, and mobile More sheet.
 * Projections are serializable props — no duplicated mutation state.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { markNotificationsReadAction, switchActiveOrgAction, refresh } =
  vi.hoisted(() => ({
    markNotificationsReadAction: vi.fn(),
    switchActiveOrgAction: vi.fn(),
    refresh: vi.fn(),
  }));

vi.mock('./notifications-bell.actions', () => ({
  markNotificationsReadAction,
}));
vi.mock('../team/_actions', () => ({ switchActiveOrgAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
  usePathname: () => '/app',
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
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));
vi.mock('./locale-switcher', () => ({
  LocaleSwitcher: () => <div data-testid="locale-switcher-inline" />,
}));

import { OrgSwitcher } from './org-switcher';
import {
  NotificationsBell,
  NotificationsBellProvider,
  LG_BREAKPOINT_PX,
  type BellNotification,
  type NotificationsBellLabels,
} from './notifications-bell';
import { MoreSheet } from './more-sheet';
import { MoreButton } from './more-button';
import { SidebarShell } from './sidebar-shell';
import type { AccountSummary } from './account-menu';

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

const NOTIFS: BellNotification[] = [
  {
    id: 'n1',
    kind: 'member_joined',
    data: { name: 'Ana' },
    createdAt: new Date().toISOString(),
    read: false,
  },
  {
    id: 'n2',
    kind: 'member_joined',
    data: { name: 'Bo' },
    createdAt: new Date().toISOString(),
    read: false,
  },
  {
    id: 'n3',
    kind: 'member_joined',
    data: { name: 'Cy' },
    createdAt: new Date().toISOString(),
    read: false,
  },
];

const ACCOUNT: AccountSummary = {
  name: 'Ana Silva',
  email: 'ana@example.com',
  image: null,
  planLabel: 'Pro plan',
  locale: 'en',
};

const WORKSPACE_OPTS = [
  { id: 'o1', name: 'Personal' },
  { id: 'o2', name: 'Recoleta Realty' },
];

function WorkspaceControl({ current = 'o2' }: { current?: string | null }) {
  return (
    <OrgSwitcher
      current={current}
      options={[{ id: 'o2', name: 'Recoleta Realty' }]}
      showPersonal
      personalLabel="Personal workspace"
      ariaLabel="Switch workspace"
      errorLabel="Could not switch workspace"
    />
  );
}

function BellControl({ unreadCount = 3 }: { unreadCount?: number }) {
  return (
    <NotificationsBell
      locale="en"
      unreadCount={unreadCount}
      notifications={NOTIFS}
      labels={LABELS}
    />
  );
}

/**
 * Mirrors the three navigation surfaces that must all expose workspace +
 * notifications without owning separate mutation sources.
 */
function renderNavigation({
  mode,
  unreadCount = 3,
}: {
  mode: 'expanded' | 'collapsed' | 'mobile';
  unreadCount?: number;
}) {
  if (mode === 'mobile') {
    return render(
      <MoreSheet
        open
        onClose={() => {}}
        locale="en"
        ariaLabel="More"
        labels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reports',
          availability: 'Availability',
          team: 'Team',
          companyListings: 'Company listings',
          settings: 'Settings',
          language: 'Language',
          cookies: 'Cookie preferences',
          close: 'Close menu',
        }}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
        workspaceSwitcher={<WorkspaceControl />}
        notifications={<BellControl unreadCount={unreadCount} />}
      />,
    );
  }

  // Desktop expanded/collapsed share SidebarShell; collapsed is forced via
  // localStorage so the same projection is used for both modes.
  if (mode === 'collapsed') {
    try {
      window.localStorage.setItem('reeltor.sidebar.collapsed', '1');
    } catch {
      /* ignore */
    }
  } else {
    try {
      window.localStorage.setItem('reeltor.sidebar.collapsed', '0');
    } catch {
      /* ignore */
    }
  }

  return render(
    <SidebarShell
      ariaLabel="App navigation"
      expandLabel="Expand sidebar"
      collapseLabel="Collapse sidebar"
    >
      <div
        data-testid="nav-chrome-header"
        className="flex items-center gap-2 p-2"
      >
        <BellControl unreadCount={unreadCount} />
      </div>
      <div data-testid="nav-chrome-workspace" className="p-2">
        <WorkspaceControl />
      </div>
    </SidebarShell>,
  );
}

afterEach(() => {
  cleanup();
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
});
beforeEach(() => {
  vi.clearAllMocks();
  markNotificationsReadAction.mockResolvedValue({ ok: true });
  switchActiveOrgAction.mockResolvedValue({ ok: true });
});

describe('navigation workspace + notification parity (UX-02, NOTIF-03)', () => {
  it.each(['expanded', 'collapsed', 'mobile'] as const)(
    '%s exposes workspace and notifications',
    async (mode) => {
      renderNavigation({ mode, unreadCount: 3 });

      // SidebarShell reads localStorage in an effect; wait for hydration on desktop.
      if (mode !== 'mobile') {
        await waitFor(() => {
          const aside = screen.getByTestId('app-sidebar');
          expect(aside.getAttribute('data-hydrated')).toBe('true');
          expect(aside.getAttribute('data-collapsed')).toBe(
            mode === 'collapsed' ? 'true' : 'false',
          );
        });
      }

      const notif = screen.getByRole('button', { name: /notifications.*3/i });
      expect(notif).toBeTruthy();
      // happy-dom does not implement layout; assert presence rather than
      // getComputedStyle visibility. Production CSS keeps these in the tree
      // for all three modes (no display:none gate on the controls themselves).
      expect(notif.getAttribute('aria-label')).toMatch(/notifications.*3/i);

      const workspace = screen.getByRole('combobox', {
        name: /switch workspace/i,
      });
      expect(workspace).toBeTruthy();
      const values = Array.from((workspace as HTMLSelectElement).options).map(
        (o) => o.textContent,
      );
      expect(values).toContain('Personal workspace');
      expect(values).toContain('Recoleta Realty');
    },
  );

  it('mobile More sheet keeps profile identity and sign-out next to Team controls', () => {
    renderNavigation({ mode: 'mobile' });
    const dialog = screen.getByRole('dialog', { name: 'More' });
    expect(within(dialog).getByText('Ana Silva')).toBeTruthy();
    expect(within(dialog).getByText('ana@example.com')).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: 'Sign out' }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: /notifications.*3/i }),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole('combobox', { name: /switch workspace/i }),
    ).toBeTruthy();
  });

  it('uses locale-prefixed routes in the mobile sheet (no bare /app paths)', () => {
    render(
      <MoreSheet
        open
        onClose={() => {}}
        locale="es-AR"
        ariaLabel="Más"
        labels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reportes',
          availability: 'Disponibilidad',
          team: 'Equipo',
          companyListings: 'Listados de la empresa',
          settings: 'Ajustes',
          language: 'Idioma',
          cookies: 'Cookies',
          close: 'Cerrar',
        }}
        account={{ ...ACCOUNT, locale: 'es-AR' }}
        signOut={<button type="button">Cerrar sesión</button>}
        showTeam
      />,
    );
    const team = screen.getByRole('link', { name: 'Equipo' });
    expect(team.getAttribute('href')).toBe('/es-AR/app/team');
    const settings = screen.getByRole('link', { name: 'Ajustes' });
    expect(settings.getAttribute('href')).toBe('/es-AR/app/settings');
  });

  it('does not duplicate mark-read mutation state across two bells', async () => {
    // Canonical provider: two mounts share one optimistic unread projection.
    markNotificationsReadAction.mockResolvedValue({ ok: true });
    render(
      <NotificationsBellProvider
        locale="en"
        unreadCount={1}
        notifications={NOTIFS}
        labels={LABELS}
      >
        <BellControl unreadCount={1} />
        <BellControl unreadCount={1} />
      </NotificationsBellProvider>,
    );
    const triggers = screen.getAllByTestId('notifications-bell-trigger');
    expect(triggers).toHaveLength(2);
    expect(
      triggers.every((t) =>
        /notifications.*1/i.test(t.getAttribute('aria-label') || ''),
      ),
    ).toBe(true);
    mockTriggerRect(triggers[0]!, { top: 12, left: 200 });
    fireEvent.click(triggers[0]!);
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    await waitFor(() =>
      expect(markNotificationsReadAction).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => {
      const after = screen.getAllByTestId('notifications-bell-trigger');
      expect(after).toHaveLength(2);
      expect(
        after.every((t) => t.getAttribute('aria-label') === 'Notifications'),
      ).toBe(true);
    });
  });
});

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

function assertPanelInsideViewport(panel: HTMLElement, vw: number, vh: number) {
  const top = Number.parseFloat(panel.style.top || '0');
  const left = Number.parseFloat(panel.style.left || '0');
  const maxHeight = Number.parseFloat(panel.style.maxHeight || '0');
  // Panel is portaled fixed; style geometry is the authoritative placement.
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left + 288).toBeLessThanOrEqual(vw);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top + maxHeight).toBeLessThanOrEqual(vh);
  expect(
    panel.closest('[data-testid="notifications-modal-portal"]')?.parentElement,
  ).toBe(document.body);
  expect(panel.className).toMatch(/fixed/);
}

describe('nested notifications overlay inside mobile More (UX-02 / NOTIF-03)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function openBellInsideMore(onClose = vi.fn()) {
    setViewport(390, 700);
    const view = render(
      <MoreSheet
        open
        onClose={onClose}
        locale="en"
        ariaLabel="More"
        labels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reports',
          availability: 'Availability',
          team: 'Team',
          companyListings: 'Company listings',
          settings: 'Settings',
          language: 'Language',
          cookies: 'Cookie preferences',
          close: 'Close menu',
        }}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
        workspaceSwitcher={<WorkspaceControl />}
        notifications={<BellControl unreadCount={3} />}
      />,
    );
    const more = screen.getByRole('dialog', { name: 'More' });
    const trigger = within(more).getByRole('button', {
      name: /notifications.*3/i,
    });
    mockTriggerRect(trigger, {
      top: 72,
      left: 338,
      right: 374,
    });
    fireEvent.click(trigger);
    const panel = screen.getByTestId('notifications-panel');
    return { view, more, trigger, panel, onClose };
  }

  it('Escape closes only the notification panel and leaves More open', async () => {
    const onClose = vi.fn();
    const { more, trigger, panel } = openBellInsideMore(onClose);

    expect(panel).toBeTruthy();
    expect(more.getAttribute('role')).toBe('dialog');
    expect(more.getAttribute('aria-labelledby')).toBeTruthy();
    expect(more.getAttribute('aria-describedby')).toBeTruthy();
    expect(panel.getAttribute('data-modal')).toBe('false');
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');

    // Defensive parent yield: even if Escape reaches More's window listener
    // while the nested panel is open, More must not dismiss.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    // Nested owner (document listener) claims Escape and closes only the panel.
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
    // More sheet stays mounted; parent onClose must not fire.
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('Tab reaches Mark all read inside the body-portaled panel without More stealing focus', async () => {
    const { panel, more } = openBellInsideMore();

    const markRead = within(panel).getByRole('button', {
      name: /mark all read/i,
    });
    // Ensure focus lands in the nested panel (mark-read is the first control).
    await waitFor(() => {
      if (!panel.contains(document.activeElement)) {
        markRead.focus();
      }
      expect(panel.contains(document.activeElement)).toBe(true);
    });
    expect(more.contains(panel)).toBe(false);
    expect(
      panel.closest('[data-testid="notifications-modal-portal"]')
        ?.parentElement,
    ).toBe(document.body);
    expect(panel.getAttribute('data-nested-overlay')).toBe('notifications');

    // Parent focus trap must not yank focus back to the sheet on Tab.
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(more.contains(document.activeElement)).toBe(false);

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(more.contains(document.activeElement)).toBe(false);

    // Keyboard activation of Mark all read still works under the nested trap.
    markNotificationsReadAction.mockResolvedValue({ ok: true });
    fireEvent.keyDown(markRead, { key: 'Enter' });
    fireEvent.click(markRead);
    await waitFor(() =>
      expect(markNotificationsReadAction).toHaveBeenCalledTimes(1),
    );
  });

  it('closing the panel restores focus to the bell trigger', async () => {
    const { trigger } = openBellInsideMore();
    const panel = screen.getByTestId('notifications-panel');
    const markRead = within(panel).getByRole('button', {
      name: /mark all read/i,
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(markRead);
    });

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('outside-click on More sheet content closes the panel without closing More', async () => {
    const onClose = vi.fn();
    const { more, trigger } = openBellInsideMore(onClose);

    expect(screen.getByTestId('notifications-panel')).toBeTruthy();

    // Click a sheet control (Settings link) — outside the panel, inside More.
    const settings = within(more).getByRole('link', { name: 'Settings' });
    fireEvent.mouseDown(settings);

    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });
});

describe('lg breakpoint dual-chrome transitions (no stranded overlays)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function stubMatchMedia() {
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
    return {
      fireChange() {
        for (const listener of [...listeners]) {
          listener({ matches: true } as MediaQueryListEvent);
        }
      },
    };
  }

  it('keeps More modal, focus, Escape, and background isolation coherent', async () => {
    stubMatchMedia();
    render(
      <MoreButton
        locale="en"
        label="More"
        sheetLabels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reports',
          availability: 'Availability',
          team: 'Team',
          companyListings: 'Company listings',
          settings: 'Settings',
          language: 'Language',
          cookies: 'Cookie preferences',
          close: 'Close menu',
        }}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
      />,
    );

    const trigger = screen.getByTestId('more-tab-trigger');
    const appRoot = trigger.parentElement!;
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'More' });
    const title = document.getElementById(
      dialog.getAttribute('aria-labelledby')!,
    );
    const description = document.getElementById(
      dialog.getAttribute('aria-describedby')!,
    );
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(title?.textContent).toBe('More');
    expect(description?.textContent).toContain('ana@example.com');
    expect(appRoot.hasAttribute('inert')).toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBe('true');

    const close = within(dialog).getByRole('button', { name: 'Close menu' });
    const last = within(dialog).getByRole('button', { name: 'Sign out' });
    await waitFor(() => expect(document.activeElement).toBe(close));

    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
      expect(appRoot.hasAttribute('inert')).toBe(false);
      expect(appRoot.hasAttribute('aria-hidden')).toBe(false);
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('closes open More sheet when chrome crosses lg', async () => {
    const media = stubMatchMedia();
    setViewport(390, 700);
    render(
      <MoreButton
        locale="en"
        label="More"
        sheetLabels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reports',
          availability: 'Availability',
          team: 'Team',
          companyListings: 'Company listings',
          settings: 'Settings',
          language: 'Language',
          cookies: 'Cookie preferences',
          close: 'Close menu',
        }}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
        notifications={<BellControl unreadCount={3} />}
      />,
    );

    fireEvent.click(screen.getByTestId('more-tab-trigger'));
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();

    media.fireChange();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    });
  });

  it('closes open notification panel and leaves no stranded portal at lg', async () => {
    const media = stubMatchMedia();
    setViewport(1280, 800);
    render(
      <NotificationsBellProvider
        locale="en"
        unreadCount={3}
        notifications={NOTIFS}
        labels={LABELS}
      >
        <div data-testid="desktop-surface">
          <BellControl unreadCount={3} />
        </div>
        <div data-testid="mobile-surface">
          <BellControl unreadCount={3} />
        </div>
      </NotificationsBellProvider>,
    );

    const triggers = screen.getAllByRole('button', {
      name: /notifications.*3/i,
    });
    mockTriggerRect(triggers[0]!, { top: 12, left: 200 });
    fireEvent.click(triggers[0]!);
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();
    expect(
      document.querySelectorAll('[data-testid="notifications-panel"]'),
    ).toHaveLength(1);

    media.fireChange();
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
    });
    expect(document.body.querySelector('[data-nested-overlay]')).toBeNull();
  });

  it('closes nested notifications and More together on a mobile-to-desktop transition', async () => {
    const media = stubMatchMedia();
    setViewport(390, 700);
    render(
      <MoreButton
        locale="en"
        label="More"
        sheetLabels={{
          whatsapp: 'WhatsApp',
          videos: 'Videos',
          marketing: 'Marketing',
          agenda: 'Agenda',
          reports: 'Reports',
          availability: 'Availability',
          team: 'Team',
          companyListings: 'Company listings',
          settings: 'Settings',
          language: 'Language',
          cookies: 'Cookie preferences',
          close: 'Close menu',
        }}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
        notifications={<BellControl unreadCount={3} />}
      />,
    );

    fireEvent.click(screen.getByTestId('more-tab-trigger'));
    const more = screen.getByRole('dialog', { name: 'More' });
    const bell = within(more).getByRole('button', {
      name: /notifications.*3/i,
    });
    mockTriggerRect(bell, { top: 72, left: 338, right: 382, width: 44 });
    fireEvent.click(bell);
    expect(screen.getByTestId('notifications-panel')).toBeTruthy();
    expect(
      document.querySelectorAll('[data-modal-portal="more-sheet"]'),
    ).toHaveLength(1);

    media.fireChange();
    await waitFor(() => {
      expect(screen.queryByTestId('notifications-panel')).toBeNull();
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
      expect(
        document.querySelector('[data-modal-portal="more-sheet"]'),
      ).toBeNull();
      expect(document.querySelector('[data-nested-overlay]')).toBeNull();
    });
  });
});

describe('notification panel geometry in real nav contexts (UX-02 / NOTIF-03)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { mode: 'expanded' as const, width: 1280, height: 800, triggerTop: 12 },
    { mode: 'collapsed' as const, width: 1280, height: 800, triggerTop: 12 },
  ])(
    'desktop $mode sidebar: opening the bell keeps the panel inside the viewport',
    async ({ mode, width, height, triggerTop }) => {
      setViewport(width, height);
      if (mode === 'collapsed') {
        window.localStorage.setItem('reeltor.sidebar.collapsed', '1');
      } else {
        window.localStorage.setItem('reeltor.sidebar.collapsed', '0');
      }

      // Clip host mimics sticky header overflow ancestors that previously ate
      // absolute bottom-full panels. Render INTO the host so React listeners stay.
      const host = document.createElement('div');
      host.style.overflow = 'hidden';
      host.style.height = '60px';
      host.style.width = mode === 'collapsed' ? '64px' : '240px';
      document.body.appendChild(host);

      try {
        render(
          <SidebarShell
            ariaLabel="App navigation"
            expandLabel="Expand sidebar"
            collapseLabel="Collapse sidebar"
          >
            <div
              data-testid="nav-chrome-header"
              className="flex items-center gap-2 p-2"
            >
              <BellControl unreadCount={3} />
            </div>
            <div data-testid="nav-chrome-workspace" className="p-2">
              <WorkspaceControl />
            </div>
          </SidebarShell>,
          { container: host },
        );

        const aside = await waitFor(() => {
          const el = screen.getByTestId('app-sidebar');
          expect(el.getAttribute('data-hydrated')).toBe('true');
          expect(el.getAttribute('data-collapsed')).toBe(
            mode === 'collapsed' ? 'true' : 'false',
          );
          return el;
        });

        const trigger = within(aside).getByRole('button', {
          name: /notifications.*3/i,
        });
        mockTriggerRect(trigger, {
          top: triggerTop,
          left: mode === 'collapsed' ? 14 : 190,
          right: mode === 'collapsed' ? 50 : 226,
        });
        fireEvent.click(trigger);

        const panel = await waitFor(() =>
          screen.getByTestId('notifications-panel'),
        );
        expect(panel.getAttribute('data-placement')).toBe('below');
        assertPanelInsideViewport(panel, width, height);
        // Not clipped: portal target is document.body, not the overflow host.
        expect(host.contains(panel)).toBe(false);
      } finally {
        cleanup();
        host.remove();
      }
    },
  );

  it.each([320, 360, 390] as const)(
    'mobile More at %spx: bell panel portals out of the sheet and stays in viewport',
    async (width) => {
      setViewport(width, 700);
      renderNavigation({ mode: 'mobile', unreadCount: 3 });
      const more = screen.getByRole('dialog', { name: 'More' });
      // Sheet already uses overflow-y-auto; force a tight clip parent.
      more.style.overflow = 'auto';
      more.style.maxHeight = '280px';

      const trigger = within(more).getByRole('button', {
        name: /notifications.*3/i,
      });
      mockTriggerRect(trigger, {
        top: 72,
        left: width - 52,
        right: width - 16,
      });
      fireEvent.click(trigger);

      const panel = await waitFor(() =>
        screen.getByTestId('notifications-panel'),
      );
      expect(panel.getAttribute('data-placement')).toBe('below');
      assertPanelInsideViewport(panel, width, 700);
      expect(more.contains(panel)).toBe(false);
      expect(
        panel.closest('[data-testid="notifications-modal-portal"]')
          ?.parentElement,
      ).toBe(document.body);
    },
  );
});

describe('role link matrix + locale/long labels (UX-02)', () => {
  it('More sheet includes Agenda at the desktop destination', () => {
    render(
      <MoreSheet
        open
        onClose={() => {}}
        locale="en"
        ariaLabel="More"
        labels={baseSheetLabels}
        account={ACCOUNT}
        signOut={<button type="button">Sign out</button>}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'More' });
    expect(
      within(dialog).getByRole('link', { name: 'Agenda' }).getAttribute('href'),
    ).toBe('/en/app/agenda');
    expect(
      within(dialog).getByRole('link', { name: 'Reports' }).getAttribute('href'),
    ).toBe('/en/app/reports');
  });

  const baseSheetLabels = {
    whatsapp: 'WhatsApp',
    videos: 'Videos',
    marketing: 'Marketing',
    agenda: 'Agenda',
    reports: 'Reports',
    availability: 'Availability',
    team: 'Team',
    companyListings: 'Company listings',
    settings: 'Settings',
    language: 'Language',
    cookies: 'Cookie preferences',
    close: 'Close menu',
  };

  it.each([
    {
      role: 'owner',
      showTeam: true,
      showCompanyListings: true,
      expectTeam: true,
      expectCompany: true,
    },
    {
      role: 'manager',
      showTeam: true,
      showCompanyListings: true,
      expectTeam: true,
      expectCompany: true,
    },
    {
      role: 'agent',
      showTeam: true,
      showCompanyListings: false,
      expectTeam: true,
      expectCompany: false,
    },
    {
      role: 'viewer',
      showTeam: true,
      showCompanyListings: true,
      expectTeam: true,
      expectCompany: true,
    },
  ] as const)(
    '$role mobile More exposes the correct Team/company links',
    ({ showTeam, showCompanyListings, expectTeam, expectCompany }) => {
      render(
        <MoreSheet
          open
          onClose={() => {}}
          locale="en"
          ariaLabel="More"
          labels={baseSheetLabels}
          account={ACCOUNT}
          signOut={<button type="button">Sign out</button>}
          showTeam={showTeam}
          showCompanyListings={showCompanyListings}
          workspaceSwitcher={<WorkspaceControl />}
          notifications={<BellControl />}
        />,
      );
      const dialog = screen.getByRole('dialog', { name: 'More' });
      expect(
        within(dialog).getByRole('link', { name: 'Agenda' }).getAttribute('href'),
      ).toBe('/en/app/agenda');
      if (expectTeam) {
        expect(
          within(dialog)
            .getByRole('link', { name: 'Team' })
            .getAttribute('href'),
        ).toBe('/en/app/team');
      } else {
        expect(within(dialog).queryByRole('link', { name: 'Team' })).toBeNull();
      }
      if (expectCompany) {
        expect(
          within(dialog)
            .getByRole('link', { name: 'Company listings' })
            .getAttribute('href'),
        ).toBe('/en/app/listings/company');
      } else {
        expect(
          within(dialog).queryByRole('link', { name: 'Company listings' }),
        ).toBeNull();
      }
    },
  );

  it('locale-prefixed long labels stay reachable and do not force bare /app paths', () => {
    render(
      <MoreSheet
        open
        onClose={() => {}}
        locale="pt-BR"
        ariaLabel="Mais"
        labels={{
          whatsapp: 'WhatsApp',
          videos: 'Vídeos longos do portfólio',
          marketing: 'Estúdio de marketing',
          agenda: 'Agenda',
          reports: 'Relatórios',
          availability: 'Disponibilidade de visitas',
          team: 'Equipe da imobiliária',
          companyListings: 'Listagens da empresa (somente leitura)',
          settings: 'Configurações da conta',
          language: 'Idioma',
          cookies: 'Preferências de cookies',
          close: 'Fechar menu',
        }}
        account={{ ...ACCOUNT, locale: 'pt-BR' }}
        signOut={<button type="button">Sair</button>}
        showTeam
        showCompanyListings
        notifications={<BellControl />}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Mais' });
    const team = within(dialog).getByRole('link', {
      name: 'Equipe da imobiliária',
    });
    const company = within(dialog).getByRole('link', {
      name: 'Listagens da empresa (somente leitura)',
    });
    expect(team.getAttribute('href')).toBe('/pt-BR/app/team');
    expect(company.getAttribute('href')).toBe('/pt-BR/app/listings/company');
    // Structural safety: sheet still scrolls rather than clipping long copy.
    expect(dialog.className).toMatch(/overflow-y-auto|overflow-x-hidden/);
    expect(within(dialog).getByText('Ana Silva')).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: /notifications.*3/i }),
    ).toBeTruthy();
  });
});
