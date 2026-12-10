'use client';

import { useState, type ReactNode } from 'react';

/**
 * Collapses the rarely-used inbox filter chips (taken-over / paused /
 * opted-out) behind a "More filters" toggle so the default filter row stays
 * short and scannable. The chips themselves are server-rendered <Link>s passed
 * as children; this only toggles their visibility. Opens by default when the
 * active filter lives in the hidden set, so the current view is never hidden.
 */
export function FilterOverflow({
  label,
  defaultOpen = false,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex min-h-8 items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.015] px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 outline-none transition hover:border-white/20 hover:text-neutral-200 focus-visible:border-sand-300/60"
      >
        {label}
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className={'h-3 w-3 transition-transform ' + (open ? 'rotate-180' : '')}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && children}
    </>
  );
}
