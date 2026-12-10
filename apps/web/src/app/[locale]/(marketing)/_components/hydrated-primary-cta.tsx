'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { fetchSignedInStatus } from '@/lib/client-session-status';

/**
 * UX-02: keep the marketing homepage cacheable (RSC always renders the public
 * demo CTA), then swap to Dashboard after mount when the public session status
 * reports an authenticated user. Loading and anonymous both keep the public
 * label so guests never flash "Dashboard". Mirrors PrimaryCta styles with
 * client-safe phosphor icons.
 */
export function HydratedPrimaryCta({
  publicHref,
  publicLabel,
  dashboardHref,
  dashboardLabel,
  compact = false,
  className,
}: {
  publicHref: string;
  publicLabel: string;
  dashboardHref: string;
  dashboardLabel: string;
  compact?: boolean;
  /** Extra layout classes (flex sizing etc.) appended after the variant. */
  className?: string;
}) {
  const [signedIn, setSignedIn] = useState(false);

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

  const href = signedIn ? dashboardHref : publicHref;
  const label = signedIn ? dashboardLabel : publicLabel;

  return (
    <Link
      href={href}
      className={`${
        compact
          ? 'group inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition active:scale-[0.98] hover:bg-sand-100'
          : 'group inline-flex items-center gap-2 rounded-full bg-sand-200 px-6 py-3 text-[15px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_30px_-10px_rgba(214,176,98,0.35)] transition active:scale-[0.98] hover:bg-sand-100'
      }${className ? ` ${className}` : ''}`}
    >
      {label}
      <ArrowRight
        weight="bold"
        className="h-4 w-4 transition group-hover:translate-x-0.5"
      />
    </Link>
  );
}
