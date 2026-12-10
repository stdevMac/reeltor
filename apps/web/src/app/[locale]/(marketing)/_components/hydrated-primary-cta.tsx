'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';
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
      className={`group ${APP_BTN_PRIMARY} ${
        compact ? 'px-4 py-2 text-sm' : 'min-h-11 px-6 py-3 text-base'
      }${className ? ` ${className}` : ''}`}
    >
      {label}
      <ArrowRight
        weight="bold"
        className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5"
      />
    </Link>
  );
}
