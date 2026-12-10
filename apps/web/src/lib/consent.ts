/**
 * Browser consent store for optional tracking (analytics, RUM, Sentry browser,
 * conversion beacons, non-essential localStorage).
 *
 * Levels:
 *   - unset     — no choice yet; treat as essential-only for optional systems
 *   - essential — auth/security/product storage only
 *   - all       — optional trackers may initialize
 *
 * Only `cookie_consent` is essential preference storage. Changing consent
 * notifies subscribers synchronously so already-mounted clients can react
 * without a full page reload. Withdrawing from `all` clears optional keys.
 */

export type ConsentLevel = 'unset' | 'essential' | 'all';

export const CONSENT_STORAGE_KEY = 'cookie_consent';

/** Prefixes of localStorage keys owned by optional trackers. */
const OPTIONAL_LOCAL_STORAGE_PREFIXES = [
  'reeltor:view:',
  'reeltor:video_play:',
  'reeltor:share:',
  'reeltor:wa_click:',
  'reeltor:contact_open:',
] as const;

type Listener = () => void;

const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A bad subscriber must not break the store.
    }
  }
}

function isConsentLevel(value: string | null): value is Exclude<ConsentLevel, 'unset'> {
  return value === 'essential' || value === 'all';
}

/**
 * Read the current consent level. SSR / no-window returns `unset`.
 * Invalid stored values are treated as `unset`.
 */
export function readConsent(): ConsentLevel {
  if (typeof window === 'undefined') return 'unset';
  try {
    const stored = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (isConsentLevel(stored)) return stored;
  } catch {
    // private mode / blocked storage
  }
  return 'unset';
}

/** True only when the visitor explicitly accepted optional tracking. */
export function allowsOptionalTracking(level: ConsentLevel = readConsent()): boolean {
  return level === 'all';
}

/**
 * Remove optional analytics keys from localStorage. Best-effort; never throws.
 * Does NOT touch `cookie_consent` itself.
 */
export function clearOptionalStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (
        OPTIONAL_LOCAL_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
      ) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

/**
 * Persist a consent choice and notify subscribers. Writing `essential` after
 * `all` clears optional storage so withdrawal takes effect immediately.
 */
export function writeConsent(level: Exclude<ConsentLevel, 'unset'>): void {
  if (typeof window === 'undefined') return;
  const previous = readConsent();
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, level);
  } catch {
    // Still notify so in-memory clients can update for this session.
  }
  if (previous === 'all' && level === 'essential') {
    clearOptionalStorage();
  }
  notify();
}

/** Reset to `unset` (withdraw). Clears optional storage. */
export function resetConsent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  } catch {
    // ignore
  }
  clearOptionalStorage();
  notify();
}

/** Subscribe to consent changes. Returns an unsubscribe function. */
export function subscribeConsent(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Snapshot for React useSyncExternalStore server render. */
export function getServerConsentSnapshot(): ConsentLevel {
  return 'unset';
}
