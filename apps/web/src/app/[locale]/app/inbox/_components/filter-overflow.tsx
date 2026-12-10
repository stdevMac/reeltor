'use client';

import { useState, type ReactNode } from 'react';
import { CaretDown } from '@phosphor-icons/react';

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
        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1 text-xs font-medium text-neutral-300 outline-none transition-colors duration-150 ease-out hover:border-white/[0.16] hover:text-neutral-100 focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        {label}
        <CaretDown
          size={12}
          weight="bold"
          aria-hidden="true"
          className={'transition-transform duration-150 ease-out ' + (open ? 'rotate-180' : '')}
        />
      </button>
      {open && children}
    </>
  );
}
