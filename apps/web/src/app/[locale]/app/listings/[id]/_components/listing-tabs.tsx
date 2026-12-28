'use client';

import { useState, useEffect, type KeyboardEvent, type ReactNode } from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { handleTablistKeyDown } from '@/lib/tablist-keyboard';
import { normalizeTab, type TabId } from './tab-state';

export interface ListingTab {
  id: TabId;
  label: string;
  content: ReactNode;
}

export function ListingTabs({ tabs, ariaLabel }: { tabs: ListingTab[]; ariaLabel: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const normalized = normalizeTab(searchParams.get('tab'));
  // A sample listing intentionally supplies only its three read-only tabs.
  // Deep links to real-listing actions must fall back to the first allowed tab.
  const initial = tabs.some((tab) => tab.id === normalized)
    ? normalized
    : (tabs[0]?.id ?? 'overview');
  const [active, setActive] = useState<TabId>(initial);
  // Mount-on-first-activation: only tabs that have been opened get their
  // content rendered (so landing on Resumen doesn't fire every tab's fetches).
  const [mounted, setMounted] = useState<Set<TabId>>(() => new Set([initial]));
  // Links on this page ("Add photo" and the like) only change ?tab=, which keeps
  // this component mounted. Follow the URL when it changes, not on every render:
  // after a click `active` is briefly ahead of it.
  const [urlTab, setUrlTab] = useState<TabId>(initial);
  if (urlTab !== initial) {
    setUrlTab(initial);
    setActive(initial);
    setMounted((prev) => (prev.has(initial) ? prev : new Set(prev).add(initial)));
  }

  // Canonicalize stale ?tab= param on mount (e.g. legacy "fotos" → "photos").
  // Only fires when the raw param differs from the resolved canonical value.
  useEffect(() => {
    const raw = searchParams.get('tab');
    if (raw !== null && raw !== initial) {
      const params = new URLSearchParams(searchParams.toString());
      params.set('tab', initial);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep links to an off-screen tab (e.g. ?tab=activity on a phone) would
  // otherwise land with the active tab hidden past the scroll fade.
  useEffect(() => {
    document
      .getElementById(`tab-${active}`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  function select(id: TabId) {
    setActive(id);
    setMounted((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', id);
    // Shallow URL update for deep-linking / back-button; no scroll jump.
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  const onTablistKeyDown = (e: KeyboardEvent<HTMLDivElement>) =>
    handleTablistKeyDown(
      e,
      tabs.map((t) => t.id),
      active,
      select,
      (id) => `tab-${id}`,
    );

  return (
    <div>
      {/* RESP (mobile audit #7): the 7-tab strip scrolls horizontally on a
          phone but the scrollbar is invisible, so the off-screen tabs (e.g.
          Activity) were undiscoverable. scroll-fade-r fades the right edge as a
          "scroll for more →" cue below sm. */}
      <div
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={onTablistKeyDown}
        className="scroll-fade-r flex gap-6 overflow-x-auto border-b border-white/[0.08] pb-px"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === active;
          return (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              role="tab"
              type="button"
              aria-selected={isActive}
              aria-controls={`panel-${tab.id}`}
              tabIndex={isActive ? 0 : -1}
              onClick={() => select(tab.id)}
              className={
                // RESP (mobile audit #7): py-3 + min-h-[44px] makes each tab a
                // ≥44px touch target (was pb-3 only ≈33px); focus ring for
                // keyboard users.
                'relative flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-sm py-3 text-sm font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sand-300/40 ' +
                (isActive
                  ? 'text-sand-100'
                  : 'text-neutral-400 hover:text-neutral-200')
              }
            >
              {tab.label}
              {isActive && (
                <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-sand-200" />
              )}
            </button>
          );
        })}
      </div>
      <div className="pt-8">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            id={`panel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`tab-${tab.id}`}
            hidden={tab.id !== active}
            aria-hidden={tab.id !== active}
          >
            {mounted.has(tab.id) ? tab.content : null}
          </div>
        ))}
      </div>
    </div>
  );
}
