'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { HydratedGuestSlot } from './hydrated-guest-slot';
import { HydratedPrimaryCta } from './hydrated-primary-cta';

/**
 * Phone-only conversion bar for the landing page. It slides in once the hero
 * CTAs have scrolled away and retires again when the footer is on screen, so
 * the primary action is always one thumb away without covering footer links
 * or the final CTA block's own buttons.
 *
 * Height is capped at 64px + safe-area. The cookie pill lifts via
 * `data-cookie-consent-avoid-bottom` so the bar never covers it.
 */
export function MobileStickyCta({
  anchorId,
  publicHref,
  publicLabel,
  dashboardHref,
  dashboardLabel,
  secondaryHref,
  secondaryLabel,
}: {
  /** Element whose exit from the viewport reveals the bar (the hero). */
  anchorId: string;
  publicHref: string;
  publicLabel: string;
  dashboardHref: string;
  dashboardLabel: string;
  secondaryHref: string;
  secondaryLabel: string;
}) {
  const [pastAnchor, setPastAnchor] = useState(false);
  const [footerVisible, setFooterVisible] = useState(false);

  useEffect(() => {
    const anchor = document.getElementById(anchorId);
    const footer = document.querySelector('footer');
    if (!anchor || typeof IntersectionObserver === 'undefined') return;

    const anchorObserver = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        setPastAnchor(!entry.isIntersecting && entry.boundingClientRect.bottom < 0);
      },
      { threshold: 0 },
    );
    anchorObserver.observe(anchor);

    let footerObserver: IntersectionObserver | null = null;
    if (footer) {
      footerObserver = new IntersectionObserver(
        ([entry]) => setFooterVisible(!!entry?.isIntersecting),
        { threshold: 0 },
      );
      footerObserver.observe(footer);
    }
    return () => {
      anchorObserver.disconnect();
      footerObserver?.disconnect();
    };
  }, [anchorId]);

  const visible = pastAnchor && !footerVisible;
  if (!visible) return null;

  return (
    <div
      data-testid="mobile-sticky-cta"
      data-cookie-consent-avoid-bottom="true"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.08] bg-neutral-950 pb-[env(safe-area-inset-bottom)] backdrop-blur-md supports-[backdrop-filter]:bg-neutral-950/95 motion-safe:animate-[sticky-cta-in_240ms_ease-out] lg:hidden"
    >
      <div className="flex h-16 items-center gap-2 px-4">
        <HydratedPrimaryCta
          publicHref={publicHref}
          publicLabel={publicLabel}
          dashboardHref={dashboardHref}
          dashboardLabel={dashboardLabel}
          compact
          className="min-h-11 flex-1 justify-center whitespace-nowrap"
        />
        <HydratedGuestSlot>
          <Link
            href={secondaryHref}
            className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full border border-white/[0.12] bg-white/[0.03] px-4 text-[13.5px] font-medium text-neutral-100 transition hover:border-sand-300/40 hover:bg-white/[0.06] active:scale-[0.98]"
          >
            {secondaryLabel}
          </Link>
        </HydratedGuestSlot>
      </div>
    </div>
  );
}
