'use client';

import { useId, useState, type ReactNode } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

/**
 * Hides dense toolbars (filter chips, secondary controls) behind a toggle on
 * phones while leaving them fully expanded from `sm` up. Children are
 * server-rendered; this only flips their visibility class, so links keep
 * working without JS once hydrated. Starts open when something is already
 * applied so the active filter is never invisible.
 */
export function MobileCollapsible({
  label,
  defaultOpen = false,
  className,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const regionId = useId();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={regionId}
        className={`mt-5 ${APP_BTN_SECONDARY} min-h-11 !text-xs sm:hidden`}
      >
        {label}
        <CaretDown
          size={12}
          weight="bold"
          aria-hidden="true"
          className={'transition-transform duration-150 ease-out ' + (open ? 'rotate-180' : '')}
        />
      </button>
      <div id={regionId} className={(open ? '' : 'hidden sm:block ') + (className ?? '')}>
        {children}
      </div>
    </>
  );
}
