import Image from 'next/image';
import Link from 'next/link';

export interface PublicFooterProps {
  /** Marketing home (`/${locale}`) — both the logo and the wordmark link here. */
  homeHref: string;
  /** Brand wordmark — always "Realtor" (proper noun, not localized). */
  brand: string;
  /** One line explaining what Realtor is (the thing buyers/agents land on). */
  whatIs: string;
  /** "Powered by Realtor." — attribution label. */
  poweredBy: string;
  /** Copyright line, e.g. "© 2026 Realtor". */
  rights: string;
  /**
   * AI honesty disclosure (agent + listing pages). Omitted on /p and /v, which
   * only carry the short attribution.
   */
  disclosure?: string;
  /**
   * Growth CTA. Present only on the demo surfaces, where the footer doubles as a
   * conversion point — it renders an emphasized button. Real buyer pages omit it
   * so it never competes with the agent's own WhatsApp CTA; there the Realtor
   * logo itself is the (tasteful) link back to the marketing site.
   */
  cta?: { href: string; label: string };
  /** Extra classes on the <footer> — used to add bottom clearance under sticky bars. */
  className?: string;
  /** Terms + Privacy — required on every buyer-facing surface that collects PII. */
  legal?: {
    termsHref: string;
    privacyHref: string;
    termsLabel: string;
    privacyLabel: string;
  };
}

export function publicFooterLegal(
  locale: string,
  labels: { terms: string; privacy: string },
): NonNullable<PublicFooterProps['legal']> {
  return {
    termsHref: `/${locale}/terms`,
    privacyHref: `/${locale}/privacy`,
    termsLabel: labels.terms,
    privacyLabel: labels.privacy,
  };
}

/**
 * Shared footer for every public-facing page (agent profile, listing detail,
 * poster /p, video /v, and their demo variants). Compact by design: a real
 * brand lockup + a one-line "what Realtor is", a CTA on demo pages, and a muted
 * attribution/disclosure micro-row. Replaces the per-page ad-hoc footers that
 * were either a bare "Powered by Realtor" line or a tall disclosure block with
 * a fake logo pill.
 */
export function PublicFooter({
  homeHref,
  brand,
  whatIs,
  poweredBy,
  rights,
  disclosure,
  cta,
  className,
  legal,
}: PublicFooterProps) {
  return (
    <footer className={`mt-16 border-t border-white/[0.06] pt-9 ${className ?? ''}`}>
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Link
            href={homeHref}
            aria-label={brand}
            className="inline-flex items-center gap-2.5 text-neutral-100 transition hover:text-sand-100"
          >
            <Image
              src="/brand/reeltor-mark.svg"
              alt=""
              width={32}
              height={32}
              aria-hidden="true"
              className="h-7 w-7 shrink-0"
            />
            <span className="font-display text-[18px] font-semibold tracking-tighter">
              {brand}
            </span>
          </Link>
          <p className="mt-2.5 max-w-[42ch] text-[13px] leading-relaxed text-neutral-400">
            {whatIs}
          </p>
        </div>
        {cta && (
          <Link
            href={cta.href}
            className="inline-flex shrink-0 min-h-11 items-center gap-1.5 rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-semibold text-neutral-950 shadow-sm transition hover:bg-sand-100 active:scale-[0.98]"
          >
            <span>{cta.label}</span>
            <span aria-hidden="true">→</span>
          </Link>
        )}
      </div>
      <div className="mt-7 flex flex-col gap-2 border-t border-white/[0.04] pt-5 text-[11.5px] leading-relaxed text-neutral-400 sm:flex-row sm:items-start sm:justify-between sm:gap-10">
        {disclosure ? (
          <p className="max-w-[70ch]">
            <span className="font-medium uppercase tracking-[0.1em] text-neutral-400">
              {poweredBy}
            </span>{' '}
            {disclosure}
          </p>
        ) : (
          <span className="font-medium uppercase tracking-[0.1em] text-neutral-400">
            {poweredBy}
          </span>
        )}
        {legal && (
          <nav
            aria-label={legal.termsLabel + ' / ' + legal.privacyLabel}
            className="flex flex-wrap items-center gap-x-4 gap-y-1"
          >
            <Link
              href={legal.termsHref}
              className="inline-flex min-h-11 items-center underline decoration-white/20 underline-offset-2 transition hover:text-neutral-200 hover:decoration-white/40"
            >
              {legal.termsLabel}
            </Link>
            <Link
              href={legal.privacyHref}
              className="inline-flex min-h-11 items-center underline decoration-white/20 underline-offset-2 transition hover:text-neutral-200 hover:decoration-white/40"
            >
              {legal.privacyLabel}
            </Link>
          </nav>
        )}
        <span className="shrink-0 whitespace-nowrap">{rights}</span>
      </div>
    </footer>
  );
}
