'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { APP_KEYCAP } from '@/components/app-chrome';

// Linear/Vercel/Stripe all surface a global ⌘K palette. With Realtor's
// graph (listings ↔ inbox ↔ leads), a single hotkey to jump anywhere is
// a sharper interaction than scanning the sidebar.
//
// v1 ships route navigation only — entity search across listings + leads
// is the right follow-up (needs a server endpoint), so keep the contract
// here narrow: a list of `{ id, label, href, hint? }` items.

export interface PaletteItem {
  id: string;
  label: string;
  href: string;
  hint?: string;
}

export interface PaletteLabels {
  openLabel: string;
  triggerHint: string;
  placeholder: string;
  noResults: string;
  closeLabel: string;
}

export function CommandPalette({
  items,
  labels,
  locale,
}: {
  items: PaletteItem[];
  labels: PaletteLabels;
  /** Active locale, used to scope + localize the content-search API (R11). */
  locale: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Content-search results (listings, buyer threads) fetched from /api/search.
  // Nav destinations always show; these are appended so ⌘K can jump to actual
  // content, not just pages (R11).
  const [remote, setRemote] = useState<PaletteItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const router = useRouter();
  // Arrow-key navigation keeps DOM focus in the input and moves a *virtual*
  // active row, so the active option must be exposed via aria-activedescendant
  // (a plain visual highlight announces nothing to a screen reader).
  const listboxId = useId();
  const optionId = (i: number): string => `${listboxId}-opt-${i}`;

  // Global ⌘K / Ctrl+K open + Esc close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const isToggleCombo =
        (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      if (isToggleCombo) {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      // Microtask so the input is mounted before we focus.
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [open]);

  // UX-04: focus trap while open — Tab cycles within the dialog; Esc closes.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return;
      const root = document.querySelector<HTMLElement>(
        '[data-testid="command-palette-overlay"]',
      );
      if (!root) return;
      const focusable = root.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const navMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => {
      const hay = (it.label + ' ' + (it.hint ?? '')).toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  // Nav destinations first, then live content results.
  const filtered = useMemo(
    () => [...navMatches, ...remote],
    [navMatches, remote],
  );

  // Debounced content search. Clears for queries < 2 chars so a bare "/"
  // still shows nav destinations. Aborts in-flight requests on keystroke.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setRemote([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(
        `/api/search?q=${encodeURIComponent(q)}&locale=${encodeURIComponent(locale)}`,
        { signal: controller.signal },
      )
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((data: { items?: PaletteItem[] }) => {
          setRemote(Array.isArray(data.items) ? data.items : []);
        })
        .catch(() => {
          /* aborted or network error — keep nav-only results */
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, locale]);

  // Reset content results when the palette closes.
  useEffect(() => {
    if (!open) setRemote([]);
  }, [open]);

  // Keep active row in range.
  useEffect(() => {
    if (active >= filtered.length) setActive(Math.max(0, filtered.length - 1));
  }, [active, filtered.length]);

  // Arrow-key navigation past the listbox's max-height must keep the active
  // row visible; DOM focus stays in the input so the browser won't do it.
  useEffect(() => {
    if (!open) return;
    document
      .getElementById(optionId(active))
      ?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, open]);

  // ⌘ is meaningless on Windows/Linux keyboards; show the key they'd press.
  const [modKey, setModKey] = useState('⌘');
  useEffect(() => {
    const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
    setModKey(isMac ? '⌘' : 'Ctrl');
  }, []);

  const onSelect = (item: PaletteItem | undefined): void => {
    if (!item) return;
    setOpen(false);
    router.push(item.href);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={labels.openLabel}
        title={labels.triggerHint}
        data-testid="command-palette-trigger"
        // Upper-right placement keeps the desktop trigger outside the cookie
        // consent panel and locale switcher zones. The trigger is hidden below
        // md anyway, so mobile bottom chrome is unaffected.
        className="fixed right-4 top-4 z-40 hidden items-center gap-2 rounded-lg border border-white/[0.08] bg-surface/95 px-3 py-1.5 text-xs font-medium text-neutral-300 shadow-lg backdrop-blur-md transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-neutral-50 md:inline-flex"
      >
        <kbd aria-hidden="true" className={APP_KEYCAP}>
          {modKey}&thinsp;K
        </kbd>
        <span>{labels.openLabel}</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[18vh] backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={labels.openLabel}
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
          data-testid="command-palette-overlay"
        >
          <div className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-white/[0.08] bg-surface shadow-2xl shadow-black/60">
            <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3">
              <MagnifyingGlass
                size={16}
                weight="regular"
                aria-hidden="true"
                className="shrink-0 text-neutral-400"
              />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-expanded={filtered.length > 0}
                aria-controls={filtered.length > 0 ? listboxId : undefined}
                aria-activedescendant={
                  filtered.length > 0 ? optionId(active) : undefined
                }
                aria-autocomplete="list"
                aria-label={labels.placeholder}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActive((i) => Math.min(filtered.length - 1, i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActive((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    onSelect(filtered[active]);
                  }
                }}
                placeholder={labels.placeholder}
                className="flex-1 bg-transparent text-sm text-neutral-100 outline-none placeholder:text-neutral-500"
              />
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex items-center justify-center rounded-md border border-white/[0.10] bg-surface-elevated px-2 py-1 font-mono text-[11px] font-medium leading-none text-neutral-300 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-neutral-100"
              >
                {labels.closeLabel}
              </button>
            </div>
            {filtered.length === 0 ? (
              <p className="px-5 py-6 text-center text-sm text-neutral-400">
                {labels.noResults}
              </p>
            ) : (
              <ul
                id={listboxId}
                role="listbox"
                aria-label={labels.placeholder}
                className="max-h-[42vh] overflow-y-auto py-2"
              >
                {filtered.map((it, i) => (
                  <li key={it.id} role="presentation">
                    <button
                      id={optionId(i)}
                      role="option"
                      aria-selected={i === active}
                      type="button"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => onSelect(it)}
                      className={
                        'flex w-full items-center justify-between gap-4 px-5 py-2.5 text-left transition-colors duration-150 ease-out ' +
                        (i === active
                          ? 'bg-surface-elevated text-neutral-50'
                          : 'text-neutral-300 hover:bg-surface-hover hover:text-neutral-100')
                      }
                    >
                      <span className="text-sm">{it.label}</span>
                      {it.hint && (
                        <span className={APP_KEYCAP}>
                          {it.hint}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}
