'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Bell, X } from '@phosphor-icons/react';
import type { Locale } from '@reeltor/i18n';
import { usePathname } from '@/i18n/navigation';
import { markNotificationsReadAction } from './notifications-bell.actions';

/** Kinds the bell can render; mirrors NotificationKind in @reeltor/db. */
export type BellNotificationKind =
  | 'member_joined'
  | 'member_left'
  | 'cap_reached'
  | 'billing_dispute_opened'
  | 'lead_unclaimed'
  | 'lead_assigned'
  | 'lead_dormant_warning'
  | 'lead_matches_listing';

/** One serializable notification row handed to the client bell. */
export interface BellNotification {
  id: string;
  kind: BellNotificationKind;
  /** Small render payload: { name?, kind?, count? }. */
  data: { name?: string; kind?: string; count?: number | string };
  /** ISO timestamp (server Date serialized) for the relative time. */
  createdAt: string;
  /** True when read_at is set. */
  read: boolean;
}

export interface NotificationsBellLabels {
  /** aria-label + popover heading. */
  title: string;
  /** Empty-state body. */
  empty: string;
  /** Accessible label for the panel close button. */
  close: string;
  /** "Mark all read" button label. */
  markRead: string;
  /** Announced when mark-all-read fails (role=alert). */
  markReadError: string;
  /** ICU-ish templates per kind, e.g. "{name} joined your team." */
  memberJoined: string;
  memberLeft: string;
  capReached: string;
  /** Static line for an opened card dispute (no placeholders). */
  billingDisputeOpened: string;
  /** Unclaimed lead escalation (owner). */
  leadUnclaimed: string;
  /** A buyer was handed to the reader. */
  leadAssigned: string;
  /** Quiet lead about to sleep. */
  leadDormantWarning: string;
  /** New listing matches N leads. */
  leadMatchesListing: string;
  /** Localized labels for cap_reached data.kind enums. */
  kindVideo: string;
  kindMessage: string;
  kindTouchup: string;
}

const PANEL_WIDTH_PX = 288; // w-72
const PANEL_GAP_PX = 8;
const VIEWPORT_PAD_PX = 8;
/** Preferred max height before internal scroll; clamped to viewport. */
const PANEL_MAX_HEIGHT_PX = 360;
/** Tailwind `lg` breakpoint — desktop chrome takes over at this width. */
export const LG_BREAKPOINT_PX = 1024;

export type NotificationPanelPlacement = 'below' | 'above';

export interface NotificationPanelGeometry {
  top: number;
  left: number;
  maxHeight: number;
  placement: NotificationPanelPlacement;
}

export interface ViewportMetrics {
  width: number;
  height: number;
  /** visualViewport.offsetTop when available (iOS keyboard / pinch). */
  offsetTop: number;
  offsetLeft: number;
  safeTop: number;
  safeRight: number;
  safeBottom: number;
  safeLeft: number;
}

/**
 * Resolve layout viewport metrics for panel clamping. Prefers visualViewport
 * (mobile browser chrome / soft keyboard) and folds CSS safe-area insets so
 * the panel never sits under the notch or home indicator.
 */
export function readViewportMetrics(
  win: Window = window,
  doc: Document = document,
): ViewportMetrics {
  const vv = win.visualViewport;
  const width = Math.max(1, vv?.width ?? win.innerWidth ?? 1);
  const height = Math.max(1, vv?.height ?? win.innerHeight ?? 1);
  const offsetTop = vv?.offsetTop ?? 0;
  const offsetLeft = vv?.offsetLeft ?? 0;

  // Measure env(safe-area-inset-*) via a probe so JS geometry matches CSS.
  let safeTop = 0;
  let safeRight = 0;
  let safeBottom = 0;
  let safeLeft = 0;
  if (doc?.documentElement) {
    const probe = doc.createElement('div');
    probe.style.cssText =
      'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;' +
      'padding-top:env(safe-area-inset-top);' +
      'padding-right:env(safe-area-inset-right);' +
      'padding-bottom:env(safe-area-inset-bottom);' +
      'padding-left:env(safe-area-inset-left);';
    doc.documentElement.appendChild(probe);
    const cs = win.getComputedStyle(probe);
    safeTop = Number.parseFloat(cs.paddingTop) || 0;
    safeRight = Number.parseFloat(cs.paddingRight) || 0;
    safeBottom = Number.parseFloat(cs.paddingBottom) || 0;
    safeLeft = Number.parseFloat(cs.paddingLeft) || 0;
    probe.remove();
  }

  return {
    width,
    height,
    offsetTop,
    offsetLeft,
    safeTop,
    safeRight,
    safeBottom,
    safeLeft,
  };
}

export function geometriesEqual(
  a: NotificationPanelGeometry | null,
  b: NotificationPanelGeometry | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.top === b.top &&
    a.left === b.left &&
    a.maxHeight === b.maxHeight &&
    a.placement === b.placement
  );
}

/**
 * Place the fixed notification panel relative to the trigger so it stays fully
 * inside the (visual) viewport, respecting safe-area insets. Prefer opening
 * below top-mounted headers; open above only when the trigger sits near the
 * bottom and there is more room above.
 *
 * Pure geometry helper — exported for unit tests without mounting React.
 */
export function computeNotificationPanelGeometry(
  trigger: DOMRect,
  viewport: {
    width: number;
    height: number;
    offsetTop?: number;
    offsetLeft?: number;
    safeTop?: number;
    safeRight?: number;
    safeBottom?: number;
    safeLeft?: number;
  },
  preferredHeight = PANEL_MAX_HEIGHT_PX,
): NotificationPanelGeometry {
  const vw = Math.max(viewport.width, 1);
  const vh = Math.max(viewport.height, 1);
  const offsetTop = viewport.offsetTop ?? 0;
  const offsetLeft = viewport.offsetLeft ?? 0;
  const padTop = VIEWPORT_PAD_PX + (viewport.safeTop ?? 0);
  const padRight = VIEWPORT_PAD_PX + (viewport.safeRight ?? 0);
  const padBottom = VIEWPORT_PAD_PX + (viewport.safeBottom ?? 0);
  const padLeft = VIEWPORT_PAD_PX + (viewport.safeLeft ?? 0);

  // Work in visual-viewport coordinates, then convert back to layout/fixed.
  const triggerTop = trigger.top - offsetTop;
  const triggerBottom = trigger.bottom - offsetTop;
  const triggerRight = trigger.right - offsetLeft;

  // Never force a nominal minimum taller than the usable visual viewport.
  // A short viewport can occur with mobile browser chrome or the soft keyboard;
  // in that state containment is more important than preserving the usual
  // 120px panel minimum.
  const usableHeight = Math.max(1, vh - padTop - padBottom);
  const maxHeight = Math.max(1, Math.min(preferredHeight, usableHeight));

  const spaceBelow = vh - triggerBottom - PANEL_GAP_PX - padBottom;
  const spaceAbove = triggerTop - PANEL_GAP_PX - padTop;
  // Top-mounted triggers (sidebar header, More sheet header) must open below.
  // Only flip above when below cannot fit a usable panel and above has more room.
  const placement: NotificationPanelPlacement =
    spaceBelow >= Math.min(160, maxHeight) || spaceBelow >= spaceAbove
      ? 'below'
      : 'above';

  let topVv: number;
  if (placement === 'below') {
    topVv = triggerBottom + PANEL_GAP_PX;
    if (topVv + maxHeight > vh - padBottom) {
      topVv = Math.max(padTop, vh - padBottom - maxHeight);
    }
  } else {
    topVv = triggerTop - PANEL_GAP_PX - maxHeight;
    if (topVv < padTop) topVv = padTop;
  }

  // Align panel's right edge with the trigger's right edge, clamp horizontally.
  let leftVv = triggerRight - PANEL_WIDTH_PX;
  leftVv = Math.max(padLeft, Math.min(leftVv, vw - PANEL_WIDTH_PX - padRight));

  const available =
    placement === 'below'
      ? vh - padBottom - topVv
      : triggerTop - PANEL_GAP_PX - padTop;
  const clampedMaxHeight = Math.max(1, Math.min(maxHeight, available));

  return {
    top: topVv + offsetTop,
    left: leftVv + offsetLeft,
    maxHeight: clampedMaxHeight,
    placement,
  };
}

/**
 * Fill a "{name}"/"{kind}" template with the notification payload. Missing
 * placeholders render as an empty string so a malformed payload never crashes
 * the bell. This is a tiny local ICU substitute (the strings only use {name}
 * and {kind}); no next-intl runtime needed on the client.
 */
function fillTemplate(
  template: string,
  data: { name?: string; kind?: string; count?: string | number },
): string {
  const count =
    data.count === undefined || data.count === null
      ? ''
      : String(data.count).trim();
  return template
    .replace('{name}', data.name?.trim() || '')
    .replace('{kind}', data.kind?.trim() || '')
    .replace('{count}', count);
}

/** Map stored cap kind enums to localized UI labels before interpolation. */
function localizeCapKind(
  kind: string | undefined,
  labels: NotificationsBellLabels,
): string {
  switch (kind) {
    case 'video':
      return labels.kindVideo;
    case 'message':
      return labels.kindMessage;
    case 'touchup':
      return labels.kindTouchup;
    default:
      return kind?.trim() || '';
  }
}

function messageFor(
  n: BellNotification,
  labels: NotificationsBellLabels,
): string {
  switch (n.kind) {
    case 'member_joined':
      return fillTemplate(labels.memberJoined, n.data);
    case 'member_left':
      return fillTemplate(labels.memberLeft, n.data);
    case 'cap_reached':
      return fillTemplate(labels.capReached, {
        name: n.data.name,
        kind: localizeCapKind(n.data.kind, labels),
      });
    case 'billing_dispute_opened':
      // Static line. The dispute payload (amount, reason, our evidence
      // deadline) stays server side: none of it belongs in the bell.
      return labels.billingDisputeOpened;
    case 'lead_unclaimed':
      return labels.leadUnclaimed;
    case 'lead_assigned':
      return labels.leadAssigned;
    case 'lead_dormant_warning':
      return labels.leadDormantWarning;
    case 'lead_matches_listing':
      return fillTemplate(labels.leadMatchesListing, {
        count: n.data.count != null ? String(n.data.count) : '0',
      });
    default:
      return '';
  }
}

/** Short relative time, locale-aware, degrading to an empty label on any parse
 *  failure. Uses Intl so no date library is bundled. */
function relativeTime(iso: string, locale: Locale): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diffMs = then - Date.now();
  const abs = Math.abs(diffMs);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (abs < min) return rtf.format(Math.round(diffMs / 1000), 'second');
  if (abs < hour) return rtf.format(Math.round(diffMs / min), 'minute');
  if (abs < day) return rtf.format(Math.round(diffMs / hour), 'hour');
  return rtf.format(Math.round(diffMs / day), 'day');
}

/** Accessible name for the trigger: include unread count for screen readers. */
export function notificationsBellAriaLabel(
  title: string,
  unreadCount: number,
): string {
  if (unreadCount <= 0) return title;
  const shown = unreadCount > 99 ? '99+' : String(unreadCount);
  return `${title}, ${shown}`;
}

// ── Shared optimistic state (one source of truth for all mounted bells) ─────

interface NotificationsBellShared {
  locale: Locale;
  labels: NotificationsBellLabels;
  localUnread: number;
  localNotifications: BellNotification[];
  error: string | null;
  pending: boolean;
  markAll: () => void;
}

const NotificationsBellContext = createContext<NotificationsBellShared | null>(
  null,
);

/**
 * Single optimistic projection for every NotificationsBell mount (sidebar +
 * mobile More). Mark-all-read mutates once; every trigger badge stays coherent
 * without dual independent useState islands.
 */
export function NotificationsBellProvider({
  locale,
  unreadCount,
  notifications,
  labels,
  children,
}: {
  locale: Locale;
  unreadCount: number;
  notifications: BellNotification[];
  labels: NotificationsBellLabels;
  children: ReactNode;
}) {
  const [pending, startTransition] = useTransition();
  const [localUnread, setLocalUnread] = useState(unreadCount);
  const [localNotifications, setLocalNotifications] = useState(notifications);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocalUnread(unreadCount);
    setLocalNotifications(notifications);
  }, [unreadCount, notifications]);

  const markAll = useCallback(() => {
    const prevUnread = localUnread;
    const prevNotifications = localNotifications;
    setError(null);
    setLocalUnread(0);
    setLocalNotifications((list) =>
      list.map((n) => (n.read ? n : { ...n, read: true })),
    );
    startTransition(async () => {
      const res = await markNotificationsReadAction();
      if (!res || !res.ok) {
        setLocalUnread(prevUnread);
        setLocalNotifications(prevNotifications);
        setError(labels.markReadError);
      }
    });
  }, [localUnread, localNotifications, labels.markReadError]);

  const value = useMemo(
    () => ({
      locale,
      labels,
      localUnread,
      localNotifications,
      error,
      pending,
      markAll,
    }),
    [locale, labels, localUnread, localNotifications, error, pending, markAll],
  );

  return (
    <NotificationsBellContext.Provider value={value}>
      {children}
    </NotificationsBellContext.Provider>
  );
}

function useBellProjection(props: {
  locale: Locale;
  unreadCount: number;
  notifications: BellNotification[];
  labels: NotificationsBellLabels;
}): NotificationsBellShared {
  const shared = useContext(NotificationsBellContext);
  // Standalone (tests / isolated mounts): local optimistic island.
  const [pending, startTransition] = useTransition();
  const [localUnread, setLocalUnread] = useState(props.unreadCount);
  const [localNotifications, setLocalNotifications] = useState(
    props.notifications,
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (shared) return;
    setLocalUnread(props.unreadCount);
    setLocalNotifications(props.notifications);
  }, [shared, props.unreadCount, props.notifications]);

  const markAllLocal = useCallback(() => {
    const prevUnread = localUnread;
    const prevNotifications = localNotifications;
    setError(null);
    setLocalUnread(0);
    setLocalNotifications((list) =>
      list.map((n) => (n.read ? n : { ...n, read: true })),
    );
    startTransition(async () => {
      const res = await markNotificationsReadAction();
      if (!res || !res.ok) {
        setLocalUnread(prevUnread);
        setLocalNotifications(prevNotifications);
        setError(props.labels.markReadError);
      }
    });
  }, [localUnread, localNotifications, props.labels.markReadError]);

  if (shared) return shared;

  return {
    locale: props.locale,
    labels: props.labels,
    localUnread,
    localNotifications,
    error,
    pending,
    markAll: markAllLocal,
  };
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function NotificationsBell({
  locale,
  unreadCount,
  notifications,
  labels,
}: {
  locale: Locale;
  unreadCount: number;
  notifications: BellNotification[];
  labels: NotificationsBellLabels;
}) {
  const pathname = usePathname() ?? '';
  const {
    locale: resolvedLocale,
    labels: resolvedLabels,
    localUnread,
    localNotifications,
    error,
    pending,
    markAll,
  } = useBellProjection({ locale, unreadCount, notifications, labels });

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState<NotificationPanelGeometry | null>(
    null,
  );
  const [portalReady, setPortalReady] = useState(false);
  /** Nested under the mobile More modal portal — non-modal dialog semantics. */
  const [nestedInMore, setNestedInMore] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const focusedOnOpenRef = useRef(false);
  const inertRestoreRef = useRef<
    Array<{ element: Element; inert: string | null; ariaHidden: string | null }>
  >([]);
  const reactId = useId();
  const idBase = `notifications-panel-${reactId.replace(/:/g, '')}`;
  const panelId = idBase;
  const titleId = `${idBase}-title`;
  const descriptionId = `${idBase}-desc`;

  useEffect(() => {
    setPortalReady(true);
  }, []);

  // Shared Next layouts survive client navigation. Dismiss the body portal on
  // a pathname change without moving focus back into the route being replaced.
  const previousPathnameRef = useRef(pathname);
  useEffect(() => {
    if (previousPathnameRef.current === pathname) return;
    previousPathnameRef.current = pathname;
    setOpen(false);
    focusedOnOpenRef.current = false;
  }, [pathname]);

  const closePanel = useCallback((opts?: { restoreFocus?: boolean }) => {
    setOpen(false);
    if (opts?.restoreFocus !== false) {
      // Defer so close-related layout/inert teardown cannot race focus restore.
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  const updateGeometry = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const metrics = readViewportMetrics();
    const next = computeNotificationPanelGeometry(
      trigger.getBoundingClientRect(),
      metrics,
    );
    setGeometry((prev) => (geometriesEqual(prev, next) ? prev : next));
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setGeometry(null);
      focusedOnOpenRef.current = false;
      return;
    }
    setNestedInMore(
      !!document.querySelector('[data-modal-portal="more-sheet"]'),
    );
    updateGeometry();
    window.addEventListener('resize', updateGeometry);
    window.addEventListener('scroll', updateGeometry, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updateGeometry);
    vv?.addEventListener('scroll', updateGeometry);
    return () => {
      window.removeEventListener('resize', updateGeometry);
      window.removeEventListener('scroll', updateGeometry, true);
      vv?.removeEventListener('resize', updateGeometry);
      vv?.removeEventListener('scroll', updateGeometry);
    };
  }, [open, updateGeometry]);

  // Close/reset when chrome crosses the lg breakpoint so a body-portaled panel
  // never outlives the host surface that opened it (sidebar ↔ tab bar swap).
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(`(min-width: ${LG_BREAKPOINT_PX}px)`);
    const onChromeChange = () => {
      setOpen(false);
      focusedOnOpenRef.current = false;
    };
    mq.addEventListener('change', onChromeChange);
    return () => mq.removeEventListener('change', onChromeChange);
  }, []);

  // Focus into the panel once per open — geometry updates must not steal focus.
  useLayoutEffect(() => {
    if (!open || !geometry || !portalReady) return;
    if (focusedOnOpenRef.current) return;
    const panel = panelRef.current;
    if (!panel) return;
    focusedOnOpenRef.current = true;
    const firstFocusable = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    const target = firstFocusable ?? panel;
    // Defer one frame so portal + inert teardown of prior chrome settle first.
    requestAnimationFrame(() => {
      if (!panelRef.current || !focusedOnOpenRef.current) return;
      target.focus();
    });
  }, [open, geometry, portalReady]);

  // Desktop / standalone modal model: inert background siblings. Nested under
  // More stays a non-modal popup so the parent sheet keeps ownership.
  useEffect(() => {
    if (!open || nestedInMore || !portalReady) return;
    const portal = portalRef.current;
    if (!portal || !portal.isConnected) return;
    const siblings = Array.from(document.body.children)
      .filter((el) => el !== portal)
      .map((element) => ({
        element,
        inert: element.getAttribute('inert'),
        ariaHidden: element.getAttribute('aria-hidden'),
      }));
    inertRestoreRef.current = siblings;
    for (const { element } of siblings) {
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
    }
    return () => {
      for (const { element, inert, ariaHidden } of inertRestoreRef.current) {
        if (inert === null) element.removeAttribute('inert');
        else element.setAttribute('inert', inert);
        if (ariaHidden === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', ariaHidden);
      }
      inertRestoreRef.current = [];
    };
  }, [open, nestedInMore, portalReady, geometry]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Nested overlay ownership: claim Escape so parent sheets (More) stay open.
        event.preventDefault();
        event.stopPropagation();
        closePanel();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      // Full modal trap on desktop; nested relies on More's expanded trap.
      if (nestedInMore) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      const els = focusable.length > 0 ? focusable : [panel];
      const first = els[0]!;
      const last = els[els.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (active === last || !panel.contains(active))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      closePanel();
    };
    // Bubble phase on document runs before window listeners on MoreSheet, so
    // stopPropagation keeps the parent Escape handler from also firing.
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, closePanel, nestedInMore]);

  const badge =
    localUnread > 0 ? (localUnread > 99 ? '99+' : localUnread) : null;
  const rows = useMemo(
    () =>
      localNotifications.map((n) => ({
        id: n.id,
        message: messageFor(n, resolvedLabels),
        when: relativeTime(n.createdAt, resolvedLocale),
        read: n.read,
      })),
    [localNotifications, resolvedLabels, resolvedLocale],
  );

  const ariaLabel = notificationsBellAriaLabel(
    resolvedLabels.title,
    localUnread,
  );

  // Nested under More: non-modal dialog (parent keeps modal ownership).
  // Desktop standalone: full modal dialog with trap + inert.
  const isModal = open && !nestedInMore;
  const descriptionText =
    rows.length === 0
      ? resolvedLabels.empty
      : rows
          .slice(0, 3)
          .map((r) => r.message)
          .filter(Boolean)
          .join(' ');

  const panel =
    open && geometry && portalReady
      ? createPortal(
          <div
            ref={portalRef}
            data-testid="notifications-modal-portal"
            className="pointer-events-none fixed inset-0 z-[80]"
          >
            {isModal && (
              <div
                aria-hidden="true"
                data-testid="notifications-modal-backdrop"
                className="pointer-events-auto absolute inset-0 bg-neutral-950/35 backdrop-blur-[1px]"
                onPointerDown={(event) => {
                  event.stopPropagation();
                  closePanel();
                }}
              />
            )}
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-modal={isModal ? 'true' : undefined}
              aria-labelledby={titleId}
              aria-describedby={descriptionId}
              // Nested overlay marker: parent modals (More sheet) yield Escape and
              // expand their focus trap to include this body-portaled panel.
              data-nested-overlay="notifications"
              data-testid="notifications-panel"
              data-placement={geometry.placement}
              data-modal={isModal ? 'true' : 'false'}
              tabIndex={-1}
              className="pointer-events-auto fixed z-[1] flex w-72 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-surface shadow-2xl shadow-black/50 outline-none"
              style={{
                top: geometry.top,
                left: geometry.left,
                maxHeight: geometry.maxHeight,
              }}
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2">
                <p
                  id={titleId}
                  className="min-w-0 flex-1 font-sans text-xs font-medium text-sand-200"
                >
                  {resolvedLabels.title}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  {rows.length > 0 && localUnread > 0 && (
                    <button
                      type="button"
                      onClick={markAll}
                      disabled={pending}
                      className="min-h-11 min-w-11 rounded-lg px-2 py-1 text-xs font-medium leading-tight text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 disabled:opacity-50"
                    >
                      {resolvedLabels.markRead}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={resolvedLabels.close}
                    title={resolvedLabels.close}
                    onClick={() => closePanel()}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100"
                  >
                    <X size={16} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <p id={descriptionId} className="sr-only">
                {descriptionText}
              </p>

              {error && (
                <p
                  role="alert"
                  className="shrink-0 border-b border-rose-400/20 bg-rose-500/[0.08] px-3 py-2 text-xs text-rose-100"
                >
                  {error}
                </p>
              )}

              {rows.length === 0 ? (
                <p className="min-h-0 flex-1 overflow-y-auto px-3 py-6 text-center text-xs text-neutral-400">
                  {resolvedLabels.empty}
                </p>
              ) : (
                <ul
                  data-testid="notifications-list"
                  className="min-h-0 flex-1 divide-y divide-white/[0.04] overflow-y-auto py-1"
                >
                  {rows.map((r) => (
                    <li
                      key={r.id}
                      className={
                        'flex items-start gap-2 px-3 py-2.5 text-xs ' +
                        (r.read ? 'text-neutral-400' : 'text-neutral-100')
                      }
                    >
                      {!r.read && (
                        <span
                          aria-hidden="true"
                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sand-300"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words leading-snug">
                          {r.message}
                        </span>
                        {r.when && (
                          <span className="mt-1 block font-mono text-[11px] tabular-nums text-neutral-500">
                            {r.when}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="relative" data-testid="notifications-bell-root">
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-controls={panelId}
        aria-expanded={open}
        data-testid="notifications-bell-trigger"
        onClick={() => setOpen((v) => !v)}
        className="relative flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/[0.08] bg-surface text-neutral-300 transition-colors duration-150 ease-out hover:border-sand-300/30 hover:bg-surface-hover hover:text-neutral-100"
      >
        <Bell size={18} weight="regular" aria-hidden="true" />
        {badge !== null && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 flex min-w-[16px] items-center justify-center rounded-full bg-sand-300 px-1 font-mono text-[10px] font-semibold tabular-nums leading-none text-neutral-950"
            style={{ height: 16 }}
          >
            {badge}
          </span>
        )}
      </button>
      {panel}
    </div>
  );
}
