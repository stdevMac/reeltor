'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DotsThree } from '@phosphor-icons/react';
import { usePathname } from '@/i18n/navigation';
import { MoreSheet } from './more-sheet';
import type { AccountSummary } from './account-menu';
import { LG_BREAKPOINT_PX } from './notifications-bell';

/** Exported for breakpoint transition tests. */
export { LG_BREAKPOINT_PX as MORE_LG_BREAKPOINT_PX };

const OVERFLOW_PREFIXES = [
  '/app/whatsapp',
  '/app/videos',
  '/app/marketing',
  '/app/agenda',
  '/app/reports',
  '/app/availability',
  '/app/listings/company',
  '/app/team',
  '/app/settings',
] as const;

interface MoreButtonProps {
  locale: string;
  label: string;
  sheetLabels: {
    whatsapp: string;
    videos: string;
    marketing: string;
    agenda: string;
    reports: string;
    availability: string;
    team: string;
    companyListings: string;
    settings: string;
    admin?: string;
    language: string;
    cookies: string;
    close: string;
  };
  account: AccountSummary;
  signOut: React.ReactNode;
  isAdmin?: boolean;
  showTeam?: boolean;
  showCompanyListings?: boolean;
  workspaceSwitcher?: React.ReactNode;
  notifications?: React.ReactNode;
}

export function MoreButton({
  locale,
  label,
  sheetLabels,
  account,
  signOut,
  isAdmin = false,
  showTeam = false,
  showCompanyListings = false,
  workspaceSwitcher = null,
  notifications = null,
}: MoreButtonProps) {
  const pathname = usePathname() ?? '';
  const active = OVERFLOW_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handleClose = useCallback(() => setOpen(false), []);

  // Body-portaled More must close when chrome crosses lg (tab bar ↔ sidebar)
  // so a portaled sheet never strands under the desktop sidebar chrome.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(`(min-width: ${LG_BREAKPOINT_PX}px)`);
    const onChromeChange = () => setOpen(false);
    mq.addEventListener('change', onChromeChange);
    return () => mq.removeEventListener('change', onChromeChange);
  }, []);

  // Route changes dismiss the sheet so a body-portaled dialog cannot strand
  // after navigation. Skip the initial mount so open stays controllable.
  const prevPathnameRef = useRef(pathname);
  useEffect(() => {
    if (prevPathnameRef.current === pathname) return;
    prevPathnameRef.current = pathname;
    setOpen(false);
  }, [pathname]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-current={active ? 'page' : undefined}
        data-testid="more-tab-trigger"
        className={
          'flex min-h-[44px] flex-1 flex-col items-center justify-center gap-1 transition-colors duration-150 ease-out ' +
          (active
            ? 'text-sand-200'
            : 'text-neutral-400 active:text-sand-100 hover:text-neutral-100')
        }
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <DotsThree size={20} weight="bold" aria-hidden="true" />
        <span className="text-[11px] font-medium leading-none">
          {label}
        </span>
      </button>
      <MoreSheet
        open={open}
        onClose={handleClose}
        locale={locale}
        ariaLabel={label}
        labels={sheetLabels}
        account={account}
        signOut={signOut}
        isAdmin={isAdmin}
        showTeam={showTeam}
        showCompanyListings={showCompanyListings}
        workspaceSwitcher={workspaceSwitcher}
        notifications={notifications}
        returnFocusRef={triggerRef}
      />
    </>
  );
}
