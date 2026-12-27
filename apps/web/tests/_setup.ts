/**
 * Vitest setup file — runs BEFORE any test file's `import` declarations are
 * evaluated. Locks test-only env values so modules reading `process.env` at
 * import time (`@/env`) see a stable, predictable test environment.
 */
process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';
process.env.AUTH_SECRET ??= 'test-secret-at-least-32-characters-long';
process.env.MARKETING_RETENTION_HMAC_KEY ??=
  'test-marketing-retention-key-at-least-32-bytes';
process.env.REDIS_URL ??= 'redis://localhost:6379';

// Node 22+/25 exposes an experimental global `localStorage` getter that returns
// undefined without `--localstorage-file`, shadowing happy-dom's Storage object.
// Provide a clean in-memory Storage shim in DOM test environments when missing.
if (typeof window !== 'undefined') {
  // happy-dom's Web Animations stub rejects `finished` as an unhandled error on
  // cancel; browsers mark that rejection as handled. Without `animate`, motion
  // uses its JS driver, which is all these tests need.
  delete (Element.prototype as { animate?: unknown }).animate;

  const makeMemoryStorage = (): Storage => {
    const store = new Map<string, string>();
    return {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(key: string) {
        return store.has(key) ? store.get(key)! : null;
      },
      key(index: number) {
        return Array.from(store.keys())[index] ?? null;
      },
      removeItem(key: string) {
        store.delete(key);
      },
      setItem(key: string, value: string) {
        store.set(String(key), String(value));
      },
    };
  };
  for (const prop of ['localStorage', 'sessionStorage'] as const) {
    let broken = false;
    try {
      const existing = (globalThis as Record<string, unknown>)[prop] as Storage | undefined;
      broken = !existing || typeof existing.clear !== 'function';
    } catch {
      broken = true;
    }
    if (broken) {
      const shim = makeMemoryStorage();
      Object.defineProperty(globalThis, prop, { value: shim, configurable: true, writable: true });
      Object.defineProperty(window, prop, { value: shim, configurable: true, writable: true });
    }
  }
}
