'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { ArrowRight, List, X } from '@phosphor-icons/react';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';
import { BrandLockup } from './brand-lockup';
import { LocaleSwitcher } from '../../app/_components/locale-switcher';
import { SignedInDashboardLink } from './signed-in-dashboard-link';
import type { Locale } from '@reeltor/i18n';

export function MarketingNav({
  labels,
  logoUrl,
  signInHref,
  signUpHref,
  dashboardHref,
  signedIn,
  locale,
  /** When true, hydrate session via public status probe instead of trusting signedIn. */
  hydrateSession = false,
}: {
  labels: {
    brand: string;
    problem: string;
    surfaces: string;
    pricing: string;
    teams?: string;
    compare: string;
    about?: string;
    signIn: string;
    ctaShort: string;
    dashboard: string;
    /** UX-03: required for a11y — never fall back to English. */
    toggleMenu: string;
  };
  logoUrl?: string | null;
  signInHref: string;
  signUpHref: string;
  dashboardHref: string;
  /** When true, the auth CTAs collapse to a single "Go to dashboard" link. */
  signedIn: boolean;
  locale: Locale;
  hydrateSession?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    function onClick(e: MouseEvent) {
      if (drawerRef.current && !drawerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const home = `/${locale}`;
  const navLinks = [
    { href: `${home}/demo`, label: labels.surfaces },
    ...(labels.about ? [{ href: `${home}/about`, label: labels.about }] : []),
    { href: `${home}/help`, label: labels.problem },
  ];

  return (
    <nav className="sticky top-0 z-30 border-b border-white/[0.06] bg-canvas/95 backdrop-blur-md supports-[backdrop-filter]:bg-canvas/80">
      <div className="mx-auto flex max-w-[1400px] items-center justify-between px-6 py-4 md:px-12">
        <BrandLockup href={home} label={labels.brand} logoUrl={logoUrl} />

        {/* Full desktop nav appears only at lg+ (1024px), where the 4 links +
            locale control + CTA genuinely fit. Below lg the hamburger drawer
            takes over (it carries its own locale control + links). Switching
            at md (768px) overlapped the wordmark in the 768–1023px tablet
            band. gap-7 (vs the old gap-9) keeps room at 1024–1100px. */}
        <div className="hidden items-center gap-7 lg:flex">
          {navLinks.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="text-sm text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
            >
              {l.label}
            </Link>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {/* Desktop locale switch. The hamburger drawer carries its own copy
              (lg:hidden below), so this one is lg-only to avoid duplication. */}
          <div className="hidden lg:inline-flex">
            <LocaleSwitcher currentLocale={locale} variant="inline" />
          </div>
          {hydrateSession ? (
            <SignedInDashboardLink
              dashboardHref={dashboardHref}
              dashboardLabel={labels.dashboard}
              signInHref={signInHref}
              signInLabel={labels.signIn}
              signUpHref={signUpHref}
              signUpLabel={labels.ctaShort}
            />
          ) : signedIn ? (
            <Link
              href={dashboardHref}
              className={`group ${APP_BTN_PRIMARY} min-h-11`}
            >
              {labels.dashboard}
              <ArrowRight weight="bold" className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
            </Link>
          ) : (
            <>
              <Link
                href={signInHref}
                className="hidden min-h-11 items-center px-2 text-sm text-neutral-300 transition-colors duration-150 ease-out hover:text-neutral-50 sm:inline-flex"
              >
                {labels.signIn}
              </Link>
              <Link
                href={signUpHref}
                className={`group ${APP_BTN_PRIMARY} min-h-11`}
              >
                {labels.ctaShort}
                <ArrowRight weight="bold" className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
              </Link>
            </>
          )}
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="marketing-nav-drawer"
            className="ml-1 inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/[0.08] bg-surface-elevated text-neutral-300 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-neutral-100 lg:hidden"
            aria-label={labels.toggleMenu}
          >
            {open ? <X size={18} /> : <List size={18} />}
          </button>
        </div>
      </div>

      {open && (
        <div
          id="marketing-nav-drawer"
          ref={drawerRef}
          className="border-t border-white/[0.06] bg-canvas px-6 pb-5 pt-3 lg:hidden"
        >
          <div className="flex flex-col gap-1">
            {navLinks.map((l) => (
              <a
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100"
              >
                {l.label}
              </a>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-3">
            <Link
              href={signedIn ? dashboardHref : signInHref}
              onClick={() => setOpen(false)}
              className="inline-flex min-h-11 items-center text-sm text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-200"
            >
              {signedIn ? labels.dashboard : labels.signIn}
            </Link>
            <LocaleSwitcher currentLocale={locale} variant="inline" />
          </div>
        </div>
      )}
    </nav>
  );
}
