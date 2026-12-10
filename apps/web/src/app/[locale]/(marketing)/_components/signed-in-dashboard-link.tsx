'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';
import { fetchSignedInStatus } from '@/lib/client-session-status';

/**
 * UX-02: marketing pages stay cacheable (no auth() in the RSC), but signed-in
 * visitors should see a Dashboard CTA. Hydrate from a public status probe after
 * mount.
 */
export function SignedInDashboardLink({
  dashboardHref,
  dashboardLabel,
  signInHref,
  signInLabel,
  signUpHref,
  signUpLabel,
}: {
  dashboardHref: string;
  dashboardLabel: string;
  signInHref: string;
  signInLabel: string;
  signUpHref: string;
  signUpLabel: string;
}) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSignedInStatus()
      .then((nextSignedIn) => {
        if (!cancelled) setSignedIn(nextSignedIn);
      })
      .catch(() => {
        if (!cancelled) setSignedIn(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (signedIn === true) {
    return (
      <Link
        href={dashboardHref}
        className={`group ${APP_BTN_PRIMARY} min-h-11`}
      >
        {dashboardLabel}
        <ArrowRight weight="bold" className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
      </Link>
    );
  }

  // null (loading) and false (anonymous) both show the public CTAs so the
  // cacheable HTML never flashes "Dashboard" for guests.
  return (
    <>
      <Link
        href={signInHref}
        className="hidden min-h-11 items-center px-2 text-sm text-neutral-300 transition-colors duration-150 ease-out hover:text-neutral-50 sm:inline-flex"
      >
        {signInLabel}
      </Link>
      <Link
        href={signUpHref}
        className={`group ${APP_BTN_PRIMARY} min-h-11`}
      >
        {signUpLabel}
        <ArrowRight weight="bold" className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5" />
      </Link>
    </>
  );
}
