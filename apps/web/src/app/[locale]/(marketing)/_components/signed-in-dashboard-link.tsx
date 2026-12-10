'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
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
        className="group inline-flex min-h-11 items-center gap-1.5 rounded-full bg-sand-200 px-4 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition active:scale-[0.98] hover:bg-sand-100"
      >
        {dashboardLabel}
        <ArrowRight weight="bold" className="h-4 w-4 transition group-hover:translate-x-0.5" />
      </Link>
    );
  }

  // null (loading) and false (anonymous) both show the public CTAs so the
  // cacheable HTML never flashes "Dashboard" for guests.
  return (
    <>
      <Link
        href={signInHref}
        className="hidden min-h-11 items-center px-2 text-[13px] text-neutral-300 transition hover:text-neutral-50 sm:inline-flex sm:text-[14px]"
      >
        {signInLabel}
      </Link>
      <Link
        href={signUpHref}
        className="group inline-flex min-h-11 items-center gap-1.5 rounded-full bg-sand-200 px-4 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition active:scale-[0.98] hover:bg-sand-100"
      >
        {signUpLabel}
        <ArrowRight weight="bold" className="h-4 w-4 transition group-hover:translate-x-0.5" />
      </Link>
    </>
  );
}
