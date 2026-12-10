'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';

export interface DemoCtaConfig {
  /** Short lines that rotate through the bar's headline slot. */
  rotatingMessages: string[];
  getYourOwnLabel: string;
  getYourOwnHref: string;
  /** "Try it on WhatsApp" — pinned (never rotated away) so it's always visible. */
  tryWhatsAppLabel: string;
  /** wa.me deep link to the demo number, or null when no demo number is set. */
  tryWhatsAppHref: string | null;
  bookDemoLabel: string;
  bookDemoHref: string | null;
  listingHrefBase: string; // e.g. `/${locale}/demo` — overrides the `/u/<slug>` card links
}

const BAR_STYLES = `
@keyframes reeltor-demo-fade { from { opacity: 0; transform: translateY(2px) } to { opacity: 1; transform: none } }
@media (prefers-reduced-motion: reduce) {
  .reeltor-demo-msg { animation: none !important }
}
`;

/**
 * Full-bleed, sticky "this is a live demo" bar pinned to the very top of the
 * page (rendered ABOVE <main> by the public views). At ≥sm: single row. At the
 * smallest widths the message and actions wrap into two rows so CTAs stay
 * reachable without horizontal overflow.
 */
export function DemoCta(props: DemoCtaConfig) {
  const messages = props.rotatingMessages.length > 0 ? props.rotatingMessages : [''];
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (messages.length < 2) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const id = setInterval(() => setIdx((i) => (i + 1) % messages.length), 2500);
    return () => clearInterval(id);
  }, [messages.length]);

  return (
    <aside
      data-testid="demo-cta"
      aria-label={messages[0]}
      className="sticky top-0 z-40 w-full max-w-[100vw] overflow-x-clip border-b border-sand-300/20 bg-surface/95 backdrop-blur-md"
    >
      <style>{BAR_STYLES}</style>
      <div className="mx-auto flex max-w-[1100px] min-w-0 flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-3 lg:px-10">
        <p className="flex min-w-0 items-center gap-2.5 text-sm leading-snug text-neutral-100 sm:text-base">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 shrink-0 rounded-full bg-sand-300"
          />
          <span
            key={idx}
            className="reeltor-demo-msg min-w-0 flex-1 truncate font-medium text-neutral-50"
            style={{ animation: 'reeltor-demo-fade .4s ease-out' }}
          >
            {messages[idx]}
          </span>
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
          {props.bookDemoHref && (
            <a
              href={props.bookDemoHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="demo-cta-book"
              className="hidden items-center text-xs font-medium text-neutral-300 underline decoration-white/20 underline-offset-4 transition-colors duration-150 ease-out hover:text-neutral-50 hover:decoration-white/50 sm:inline-flex"
            >
              {props.bookDemoLabel}
            </a>
          )}
          {props.tryWhatsAppHref && (
            <a
              href={props.tryWhatsAppHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="demo-cta-wa"
              className="inline-flex min-h-10 min-w-0 max-w-full items-center rounded-full border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-100 transition-colors duration-150 ease-out hover:border-emerald-300/60 hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 sm:px-4 sm:text-sm"
            >
              <span className="truncate">{props.tryWhatsAppLabel}</span>
            </a>
          )}
          <Link
            href={props.getYourOwnHref}
            data-testid="demo-cta-get-yours"
            className="inline-flex min-h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-sand-200 px-3.5 py-1.5 text-xs font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 sm:px-4 sm:text-sm"
          >
            <span className="truncate">{props.getYourOwnLabel}</span>
            <ArrowRight size={14} weight="bold" className="shrink-0" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </aside>
  );
}
