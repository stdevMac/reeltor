import type { KeyboardEvent } from 'react';

/**
 * WAI-ARIA tabs keyboard pattern for a horizontal `role="tablist"`:
 * ArrowLeft/ArrowRight cycle, Home/End jump. Returns the next tab value or
 * null when the key is not a tab-navigation key. Pair it with a roving
 * `tabIndex` (0 on the active tab, -1 elsewhere) and focus the new tab.
 */
export function nextTabForKey<T>(
  key: string,
  values: readonly T[],
  active: T,
): T | null {
  const idx = values.indexOf(active);
  if (idx === -1 || values.length === 0) return null;
  switch (key) {
    case 'ArrowRight':
      return values[(idx + 1) % values.length];
    case 'ArrowLeft':
      return values[(idx - 1 + values.length) % values.length];
    case 'Home':
      return values[0];
    case 'End':
      return values[values.length - 1];
    default:
      return null;
  }
}

export function handleTablistKeyDown<T>(
  e: KeyboardEvent<HTMLElement>,
  values: readonly T[],
  active: T,
  select: (value: T) => void,
  tabDomId: (value: T) => string,
): void {
  const next = nextTabForKey(e.key, values, active);
  if (next === null) return;
  e.preventDefault();
  select(next);
  document.getElementById(tabDomId(next))?.focus();
}
