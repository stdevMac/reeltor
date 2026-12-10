'use client';

/**
 * Listings empty state. Portal paste is the PRIMARY action: an agent's first
 * listing almost always already exists on a portal, and typing it out is the
 * single biggest drop-off in first-session activation. The manual form stays
 * available as a secondary text link for exclusive/pre-publication inventory.
 */
import Link from 'next/link';
import {
  PortalLinkPaste,
  type PortalLinkPasteLabels,
} from '@/components/listings/portal-link-paste';

export function EmptyListings({
  locale,
  body,
  manualCta,
  pasteLabels,
}: {
  locale: string;
  body: string;
  manualCta: string;
  pasteLabels: PortalLinkPasteLabels;
}) {
  return (
    <div className="mt-12 rounded-[28px] border border-white/[0.06] bg-white/[0.015] p-10">
      <p className="max-w-[60ch] text-[14.5px] leading-relaxed text-neutral-400">
        {body}
      </p>
      <div className="mt-8 max-w-xl">
        <PortalLinkPaste
          locale={locale}
          labels={pasteLabels}
          variant="bare"
          destinationHref={`/${locale}/app/listings/new?importId={id}`}
        />
      </div>
      <div className="mt-6">
        <Link
          href={`/${locale}/app/listings/new`}
          className="text-[13px] text-neutral-400 underline underline-offset-4 transition hover:text-neutral-200"
        >
          {manualCta}
        </Link>
      </div>
    </div>
  );
}
