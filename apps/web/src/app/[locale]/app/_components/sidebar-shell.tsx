'use client';

import { useEffect, useState } from 'react';
import { CaretDoubleLeft, CaretDoubleRight } from '@phosphor-icons/react';

const STORAGE_KEY = 'reeltor.sidebar.collapsed';

interface SidebarShellProps {
  ariaLabel: string;
  expandLabel: string;
  collapseLabel: string;
  children: React.ReactNode;
}

// Client wrapper around the server-rendered sidebar contents. Owns the
// manually-collapsed state (lg+ only — below lg the icon-only rail is
// already the default) and persists it across reloads via localStorage.
//
// We expose the collapsed state as a `data-collapsed` attribute on the
// <aside>. Descendants — labels, section headers — read it via Tailwind's
// `group-data-[collapsed=true]/sidebar:` variant so they can hide when the
// rail is forced shut on a wide viewport.
export function SidebarShell({
  ariaLabel,
  expandLabel,
  collapseLabel,
  children,
}: SidebarShellProps) {
  // Start uncollapsed on first paint so hydration matches SSR. Effects
  // below pick up the persisted preference and update state, swapping the
  // class string in the same transition window the CSS already animates.
  const [collapsed, setCollapsed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(STORAGE_KEY) === '1');
    } catch {
      // localStorage may be disabled (private mode, embedded webviews) —
      // fall back to expanded, which is the standard SSR state.
    }
    setHydrated(true);
  }, []);

  function toggle() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }

  return (
    <aside
      // group/sidebar exposes the collapsed state to descendants via
      // Tailwind's group-data variant.
      className={
        // Hidden below lg — mobile uses the bottom tab bar instead (UX-5/RESP-1).
        // Collapsed width is a true icon rail (72px) so avatar/bell/icons can
        // center without looking left-padded for hidden labels.
        'group/sidebar sticky top-0 z-30 hidden h-[100dvh] shrink-0 flex-col border-r border-white/[0.08] bg-canvas/90 backdrop-blur-md transition-[width] duration-200 ease-out lg:flex ' +
        (collapsed ? 'lg:w-[72px]' : 'lg:w-[240px]')
      }
      aria-label={ariaLabel}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-hydrated={hydrated ? 'true' : 'false'}
      data-testid="app-sidebar"
    >
      {children}
      {/* Manual collapse toggle. Only meaningful at lg+ (below that the
          sidebar is already an icon rail by viewport). Hidden until
          hydration so SSR and client agree. */}
      <button
        type="button"
        onClick={toggle}
        aria-label={collapsed ? expandLabel : collapseLabel}
        aria-expanded={collapsed ? 'false' : 'true'}
        data-testid="sidebar-collapse-toggle"
        className="mx-3 mb-3 hidden h-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-surface text-neutral-400 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-neutral-100 lg:flex lg:group-data-[hydrated=true]/sidebar:flex lg:group-data-[collapsed=true]/sidebar:mx-2"
      >
        {collapsed ? (
          <CaretDoubleRight size={14} weight="bold" />
        ) : (
          <CaretDoubleLeft size={14} weight="bold" />
        )}
      </button>
    </aside>
  );
}
