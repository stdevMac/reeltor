'use client';

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { LocaleSwitcher } from './locale-switcher';
import type { Locale } from '@reeltor/i18n';
import { AccountAvatar, type AccountSummary } from './account-menu';
import { useModalIsolation } from '@/components/use-modal-isolation';
import { APP_EYEBROW } from '@/components/app-chrome';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), select:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Body-portaled nested overlays (e.g. NotificationsBell) owned while More is open. */
function nestedOverlayRoots(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-nested-overlay]'),
  );
}

function focusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  locale: string;
  /** Accessible name for the dialog (the tab-bar "More" label). */
  ariaLabel?: string;
  labels: {
    whatsapp: string;
    videos: string;
    marketing: string;
    agenda: string;
    reports: string;
    availability: string;
    team: string;
    companyListings: string;
    settings: string;
    /** Admin console label; only rendered when isAdmin is true. */
    admin?: string;
    language: string;
    cookies: string;
    close: string;
  };
  account: AccountSummary;
  signOut: React.ReactNode;
  /** Server-verified via isAdminEmail(); mirrors AccountMenu. */
  isAdmin?: boolean;
  /**
   * Render the Team entry, gated identically to the desktop sidebar Team nav.
   * Members/owners + plan-eligible solo operators. Without it a member could not
   * reach the Team tab (cap/usage/leave) on a phone at all.
   */
  showTeam?: boolean;
  /** Render the Company listings entry (managers/viewers only). */
  showCompanyListings?: boolean;
  /** Workspace switcher (shared OrgSwitcher projection). Rendered when present. */
  workspaceSwitcher?: React.ReactNode;
  /** Notifications bell (shared NotificationsBell projection). */
  notifications?: React.ReactNode;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

export function MoreSheet({
  open,
  onClose,
  locale,
  ariaLabel,
  labels,
  account,
  signOut,
  isAdmin = false,
  showTeam = false,
  showCompanyListings = false,
  workspaceSwitcher = null,
  notifications = null,
  returnFocusRef,
}: MoreSheetProps) {
  const portalRoot = useModalIsolation(open, 'more-sheet');
  const sheetRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const focusedOnOpenRef = useRef(false);
  const reactId = useId();
  const titleId = `more-sheet-title-${reactId.replace(/:/g, '')}`;
  const descriptionId = `more-sheet-desc-${reactId.replace(/:/g, '')}`;

  // Modal focus management: move focus into the sheet once on open, trap Tab
  // inside the sheet (and any body-portaled nested overlays it owns) while
  // open, and restore focus to the trigger on close — without this, keyboard
  // users tab straight through to the page behind the backdrop (WCAG 2.4.3).
  //
  // Nested overlay model: when NotificationsBell (or another [data-nested-overlay]
  // surface) is open, it owns Escape; More yields and expands the Tab trap so
  // Mark all read / panel controls stay reachable instead of being stolen.
  useEffect(() => {
    if (!open || !portalRoot) {
      focusedOnOpenRef.current = false;
      return;
    }
    restoreFocusRef.current =
      returnFocusRef?.current ?? (document.activeElement as HTMLElement | null);
    const sheetFocusables = (): HTMLElement[] =>
      focusableElements(sheetRef.current);
    // Focus only once per open — re-renders / route-label updates must not steal.
    if (!focusedOnOpenRef.current) {
      sheetFocusables()[0]?.focus();
      focusedOnOpenRef.current = true;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Child nested overlays claim Escape via stopPropagation. Defensive
        // yield if a nested overlay is still mounted (event order edge cases).
        if (nestedOverlayRoots().length > 0) return;
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;

      const nestedRoots = nestedOverlayRoots();
      const active = document.activeElement as HTMLElement | null;
      const inNested =
        !!active && nestedRoots.some((root) => root.contains(active));

      // While a nested overlay holds focus, trap Tab inside it so the parent
      // sheet does not yank focus back to Close / first sheet control.
      if (inNested && nestedRoots.length > 0) {
        const nestedEls = nestedRoots.flatMap((root) =>
          focusableElements(root),
        );
        // Empty panels (no Mark all read) keep focus on the dialog root.
        if (nestedEls.length === 0) {
          for (const root of nestedRoots) nestedEls.push(root);
        }
        if (nestedEls.length === 0) return;
        const first = nestedEls[0]!;
        const last = nestedEls[nestedEls.length - 1]!;
        if (e.shiftKey && (active === first || !nestedEls.includes(active!))) {
          e.preventDefault();
          last.focus();
        } else if (
          !e.shiftKey &&
          (active === last || !nestedEls.includes(active!))
        ) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      // Sheet trap only (nested path already returned above).
      const els = sheetFocusables();
      if (els.length === 0) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      const insideSheet = !!active && !!sheetRef.current?.contains(active);
      if (e.shiftKey && (active === first || !insideSheet)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !insideSheet)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      focusedOnOpenRef.current = false;
      const target = restoreFocusRef.current;
      requestAnimationFrame(() => {
        target?.focus?.();
      });
    };
  }, [open, onClose, portalRoot, returnFocusRef]);

  if (!open || !portalRoot) return null;

  return createPortal(
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      {/* Sheet */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-label={ariaLabel}
        data-testid="more-sheet-dialog"
        className="fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-env(safe-area-inset-top))] overflow-x-hidden overflow-y-auto rounded-t-2xl border-t border-white/[0.08] bg-surface pb-[env(safe-area-inset-bottom)]"
      >
        <h2 id={titleId} className="sr-only">
          {ariaLabel ?? 'More'}
        </h2>
        <p id={descriptionId} className="sr-only">
          {account.name}. {account.email}. {account.planLabel}.
        </p>
        <div className="relative mt-2 flex min-h-11 items-center justify-center px-5">
          <div
            className="h-1 w-10 rounded-full bg-white/15"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={onClose}
            className="absolute right-5 top-0 flex min-h-11 min-w-11 items-center justify-center rounded-lg px-3 text-sm text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-50"
          >
            {labels.close}
          </button>
        </div>
        <div className="mx-5 mt-4 flex min-w-0 items-center gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated p-3">
          <AccountAvatar
            account={account}
            className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/[0.10] bg-sand-300/[0.12] font-display text-sm font-semibold text-sand-100"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-neutral-100">
              {account.name}
            </span>
            <span className="block truncate text-xs text-neutral-400">
              {account.email}
            </span>
            <span className="mt-0.5 block truncate text-xs font-medium text-sand-200/90">
              {account.planLabel}
            </span>
          </span>
          {notifications ? (
            <div className="shrink-0" data-testid="more-sheet-notifications">
              {notifications}
            </div>
          ) : null}
        </div>
        {workspaceSwitcher ? (
          <div
            data-testid="more-sheet-workspace"
            className="mx-5 mt-3 space-y-2 rounded-xl border border-white/[0.08] bg-surface-elevated p-3"
          >
            {workspaceSwitcher}
          </div>
        ) : null}
        <nav className="space-y-1 px-5 py-5">
          {[
            { href: `/${locale}/app/whatsapp`, label: labels.whatsapp },
            { href: `/${locale}/app/videos`, label: labels.videos },
            { href: `/${locale}/app/marketing`, label: labels.marketing },
            { href: `/${locale}/app/agenda`, label: labels.agenda },
            { href: `/${locale}/app/reports`, label: labels.reports },
            { href: `/${locale}/app/availability`, label: labels.availability },
            ...(showTeam
              ? [{ href: `/${locale}/app/team`, label: labels.team }]
              : []),
            ...(showCompanyListings
              ? [
                  {
                    href: `/${locale}/app/listings/company`,
                    label: labels.companyListings,
                  },
                ]
              : []),
            { href: `/${locale}/app/settings`, label: labels.settings },
            ...(isAdmin && labels.admin
              ? [{ href: `/${locale}/app/admin`, label: labels.admin }]
              : []),
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={onClose}
              className="flex min-h-11 items-center gap-3 rounded-lg px-4 py-3 text-sm text-neutral-200 transition-colors duration-150 ease-out hover:bg-surface-hover active:bg-surface-hover"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-white/[0.08] px-5 py-4">
          <p className={`mb-2 ${APP_EYEBROW} text-neutral-400`}>
            {labels.language}
          </p>
          <LocaleSwitcher currentLocale={locale as Locale} variant="inline" />
          <div className="min-h-11 px-4 py-3 text-sm text-neutral-300 [&_button]:min-h-11 [&_button]:w-full [&_button]:text-left">
            {signOut}
          </div>
        </div>
      </div>
    </>,
    portalRoot,
  );
}
