'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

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

// Scoped raw CSS for the bar: a slow warm↔cool sheen across the dark
// background (the "dynamism"), a soft fade on each rotated line, and a pulsing
// "live" dot. Namespaced class names avoid collisions; motion is disabled under
// prefers-reduced-motion.
const BAR_STYLES = `
@keyframes reeltor-demo-sheen { 0% { background-position: 0% 50% } 100% { background-position: -200% 50% } }
@keyframes reeltor-demo-fade { from { opacity: 0; transform: translateY(2px) } to { opacity: 1; transform: none } }
@keyframes reeltor-demo-pulse { 0%, 100% { opacity: 1; transform: scale(1) } 50% { opacity: .45; transform: scale(.78) } }
.reeltor-demo-bar {
  background-image: linear-gradient(100deg,
    rgba(10,10,10,0.90) 0%,
    rgba(200,150,40,0.28) 20%,
    rgba(10,10,10,0.90) 35%,
    rgba(30,120,130,0.24) 60%,
    rgba(10,10,10,0.90) 100%);
  background-size: 200% 100%;
  animation: reeltor-demo-sheen 12s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .reeltor-demo-bar { animation: none }
  .reeltor-demo-dot, .reeltor-demo-msg { animation: none !important }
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
      className="reeltor-demo-bar sticky top-0 z-40 w-full max-w-[100vw] overflow-x-clip border-b border-sand-300/20 backdrop-blur-md"
    >
      <style>{BAR_STYLES}</style>
      <div className="mx-auto flex max-w-[1100px] min-w-0 flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4 sm:py-3 lg:px-10">
        <p className="flex min-w-0 items-center gap-2 text-[13px] leading-snug text-neutral-50 sm:gap-3 sm:text-[16px] md:text-[18px]">
          <span
            aria-hidden
            className="reeltor-demo-dot inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-amber-300 shadow-[0_0_12px_rgba(252,211,77,1)]"
            style={{ animation: 'reeltor-demo-pulse 2.4s ease-in-out infinite' }}
          />
          <span
            key={idx}
            className="reeltor-demo-msg min-w-0 flex-1 truncate font-bold text-neutral-50"
            style={{ animation: 'reeltor-demo-fade .5s ease' }}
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
              className="hidden items-center text-[12.5px] text-neutral-200 underline underline-offset-2 transition hover:text-neutral-50 sm:inline-flex"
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
              className="inline-flex min-h-9 min-w-0 max-w-full items-center rounded-full border border-emerald-300/70 bg-emerald-500/25 px-3 py-1.5 text-[12px] font-semibold text-emerald-50 shadow-sm transition hover:border-emerald-300/90 hover:bg-emerald-400/35 active:scale-[0.98] sm:px-4 sm:text-[13px]"
            >
              <span className="truncate">{props.tryWhatsAppLabel}</span>
            </a>
          )}
          <Link
            href={props.getYourOwnHref}
            data-testid="demo-cta-get-yours"
            className="inline-flex min-h-9 min-w-0 max-w-full items-center gap-1 rounded-full bg-sand-200 px-3 py-1.5 text-[12px] font-semibold text-neutral-950 shadow-sm transition hover:bg-sand-100 active:scale-[0.98] sm:px-4 sm:text-[13px]"
          >
            <span className="truncate">{props.getYourOwnLabel}</span>
            <span aria-hidden>→</span>
          </Link>
        </div>
      </div>
    </aside>
  );
}
