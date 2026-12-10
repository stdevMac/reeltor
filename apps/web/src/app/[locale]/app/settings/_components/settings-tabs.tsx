'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { handleTablistKeyDown } from '@/lib/tablist-keyboard';

/**
 * Tabbed shell for the settings form.
 *
 * The whole profile is still ONE `<form>` with ONE save action — the tabs are
 * purely a presentation layer. Inactive panels are hidden with the `hidden`
 * attribute (CSS `display:none`), NOT unmounted, so every field stays in the
 * DOM and a single "Save profile" submits all tabs at once regardless of which
 * one is on screen. Voice and Danger Zone live outside the form (separate
 * lifecycles) but share the same tab switch via context.
 *
 * Active tab survives a save round-trip two ways: the server pins it back via
 * `?tab=` (no flash), and localStorage restores it on plain navigation.
 */

type TabDef = { value: string; label: string };

const TabsCtx = createContext<{
  active: string;
  setActive: (v: string) => void;
} | null>(null);

function useTabs() {
  const ctx = useContext(TabsCtx);
  if (!ctx) throw new Error('SettingsTabs context is missing');
  return ctx;
}

const STORAGE_KEY = 'reeltor:settingsTab';

function tabId(value: string): string {
  return `settings-tab-${value}`;
}

function panelId(value: string): string {
  return `settings-panel-${value}`;
}

export function SettingsTabs({
  tabs,
  initialTab,
  focusTarget,
  children,
}: {
  tabs: TabDef[];
  initialTab: string;
  focusTarget?: string;
  children: ReactNode;
}) {
  const values = tabs.map((t) => t.value);
  const fallback = values[0]!;
  const [active, setActiveState] = useState(
    values.includes(initialTab) ? initialTab : fallback,
  );

  // When the server didn't pin a specific tab (initialTab fell back to the
  // first one because there was no `?tab=`), restore the agent's last tab.
  useEffect(() => {
    if (initialTab && initialTab !== fallback) return; // server pinned a tab
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored && values.includes(stored)) setActiveState(stored);
    } catch {
      /* private mode / storage disabled — keep the default */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focusTarget) return;
    const target = document.getElementById(focusTarget);
    if (!(target instanceof HTMLElement)) return;
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
  }, [active, focusTarget]);

  const setActive = (v: string) => {
    setActiveState(v);
    try {
      window.localStorage.setItem(STORAGE_KEY, v);
    } catch {
      /* ignore */
    }
  };

  return (
    <TabsCtx.Provider value={{ active, setActive }}>
      {/* RESP (mobile audit #9): the tabs used to flex-wrap to a second row on
          a phone, which detached the active-tab underline (a -mb-px border on
          each button) from the container's bottom border. A single scrollable
          row keeps every tab on the baseline; scroll-fade-r cues the overflow. */}
      <div
        role="tablist"
        aria-orientation="horizontal"
        onKeyDown={(e) => handleTablistKeyDown(e, values, active, setActive, tabId)}
        className="scroll-fade-r mt-8 flex gap-x-1 overflow-x-auto border-b border-white/[0.07] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((t) => {
          const on = t.value === active;
          return (
            <button
              key={t.value}
              id={tabId(t.value)}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={panelId(t.value)}
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(t.value)}
              className={
                // RESP (mobile audit #9): shrink-0 keeps tabs on one scroll
                // row; min-h-[44px] is the tap target; ring-inset focus (an
                // offset ring would be clipped by the overflow-x container).
                'relative -mb-px flex min-h-[44px] shrink-0 items-center rounded-t-md px-4 py-2.5 text-sm font-medium outline-none transition-colors duration-150 ease-out focus-visible:bg-surface-elevated focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sand-300/40 ' +
                (on
                  ? 'border-b-2 border-sand-300 text-sand-100'
                  : 'border-b-2 border-transparent text-neutral-400 hover:text-neutral-200')
              }
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {children}
    </TabsCtx.Provider>
  );
}

export function SettingsTabPanel({
  value,
  children,
}: {
  value: string;
  children: ReactNode;
}) {
  const { active } = useTabs();
  return (
    <div
      id={panelId(value)}
      role="tabpanel"
      aria-labelledby={tabId(value)}
      hidden={active !== value}
      className="pt-9"
    >
      {children}
    </div>
  );
}

/** Hidden field so the save action knows which tab to return the user to. */
export function ActiveTabField() {
  const { active } = useTabs();
  return <input type="hidden" name="activeTab" value={active} readOnly />;
}

/** The save bar only makes sense on the tabs that belong to the profile form. */
export function SettingsSaveBar({
  formTabs,
  children,
}: {
  formTabs: string[];
  children: ReactNode;
}) {
  const { active } = useTabs();
  const visible = formTabs.includes(active);
  // On phones the bar docks just above the tab bar so a 2,000px profile form
  // never hides its own save button; from lg it sits inline as before.
  return (
    <div
      hidden={!visible}
      className={
        'sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-10 -mx-1 mt-10 items-center gap-4 border-t border-white/[0.06] bg-canvas/95 px-1 py-4 backdrop-blur-sm lg:static lg:bottom-auto lg:bg-transparent lg:pb-0 lg:pt-6 lg:backdrop-blur-none ' +
        (visible ? 'flex' : 'hidden')
      }
    >
      {children}
    </div>
  );
}
