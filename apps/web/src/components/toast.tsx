'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CheckCircle, WarningCircle, X } from '@phosphor-icons/react';

type ToastVariant = 'success' | 'error';

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
}

export interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

// Safe no-op fallback: a client component rendered outside the app shell
// (unit tests, public pages) never crashes because the provider is
// missing. It just skips the toast.
const NOOP_API: ToastApi = { success: () => {}, error: () => {} };

export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP_API;
}

const AUTO_DISMISS_MS = 5000;
const MAX_VISIBLE = 3;

const VARIANT_CLS: Record<ToastVariant, string> = {
  success: 'border-sand-300/35',
  error: 'border-rose-400/40',
};

function ToastIcon({ variant }: { variant: ToastVariant }) {
  if (variant === 'error') {
    return (
      <WarningCircle
        size={16}
        weight="fill"
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-rose-300"
      />
    );
  }
  return (
    <CheckCircle
      size={16}
      weight="fill"
      aria-hidden="true"
      className="mt-0.5 shrink-0 text-sand-200"
    />
  );
}

/**
 * App-wide toast provider (E1). Mount ONCE in the authenticated app layout.
 * Success = sand accent, error = rose, matching .surface-info /
 * .surface-error semantics in globals.css. Auto-dismisses after 5s.
 * Errors live in a separate assertive alert region; hover/focus-within
 * pauses dismissal. The viewport sits above the 60px mobile tab bar plus
 * its safe-area inset and drops to the normal corner on lg where the tab
 * bar is hidden (MobileTabBar is z-50 fixed bottom, see mobile-tab-bar.tsx).
 */
export function ToastProvider({
  children,
  dismissLabel,
}: {
  children: ReactNode;
  /** Localized accessible name for the per-toast dismiss button. */
  dismissLabel: string;
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  // Remaining auto-dismiss budget per toast (ms). Updated when a timer is
  // paused (hover/focus) so resume continues rather than restarting.
  const remainingMs = useRef<Map<number, number>>(new Map());
  const deadlineAt = useRef<Map<number, number>>(new Map());

  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    deadlineAt.current.delete(id);
  }, []);

  const clearToastState = useCallback(
    (id: number) => {
      clearTimer(id);
      remainingMs.current.delete(id);
    },
    [clearTimer],
  );

  useEffect(() => {
    const pending = timers.current;
    const rem = remainingMs.current;
    const deadlines = deadlineAt.current;
    return () => {
      pending.forEach((timer) => clearTimeout(timer));
      pending.clear();
      rem.clear();
      deadlines.clear();
    };
  }, []);

  const dismiss = useCallback(
    (id: number) => {
      clearToastState(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearToastState],
  );

  const scheduleDismiss = useCallback(
    (id: number, ms: number) => {
      clearTimer(id);
      remainingMs.current.set(id, ms);
      deadlineAt.current.set(id, Date.now() + ms);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), ms),
      );
    },
    [clearTimer, dismiss],
  );

  const pauseDismiss = useCallback(
    (id: number) => {
      const deadline = deadlineAt.current.get(id);
      if (deadline == null) return;
      const left = Math.max(0, deadline - Date.now());
      remainingMs.current.set(id, left);
      clearTimer(id);
    },
    [clearTimer],
  );

  const resumeDismiss = useCallback(
    (id: number) => {
      // Already scheduled (e.g. nested focus/blur) — leave alone.
      if (timers.current.has(id)) return;
      if (!remainingMs.current.has(id)) return;
      const left = remainingMs.current.get(id) ?? 0;
      if (left <= 0) {
        dismiss(id);
        return;
      }
      scheduleDismiss(id, left);
    },
    [dismiss, scheduleDismiss],
  );

  const push = useCallback(
    (message: string, variant: ToastVariant) => {
      nextId.current += 1;
      const id = nextId.current;
      setToasts((prev) => {
        const dropCount = Math.max(0, prev.length - (MAX_VISIBLE - 1));
        if (dropCount > 0) {
          for (const dropped of prev.slice(0, dropCount)) {
            clearToastState(dropped.id);
          }
        }
        return [...prev.slice(-(MAX_VISIBLE - 1)), { id, message, variant }];
      });
      scheduleDismiss(id, AUTO_DISMISS_MS);
    },
    [clearToastState, scheduleDismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (message) => push(message, 'success'),
      error: (message) => push(message, 'error'),
    }),
    [push],
  );

  const successToasts = toasts.filter((t) => t.variant === 'success');
  const errorToasts = toasts.filter((t) => t.variant === 'error');

  const renderToast = (toast: ToastItem) => {
    return (
      <div
        key={toast.id}
        data-toast-id={toast.id}
        onMouseEnter={() => pauseDismiss(toast.id)}
        onMouseLeave={() => resumeDismiss(toast.id)}
        onFocusCapture={() => pauseDismiss(toast.id)}
        onBlurCapture={(e) => {
          // Only resume when focus leaves the toast entirely.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            resumeDismiss(toast.id);
          }
        }}
        className={
          'pointer-events-auto flex w-full max-w-[360px] items-start gap-3 rounded-2xl border bg-surface/95 p-4 shadow-2xl shadow-black/50 backdrop-blur-md ' +
          VARIANT_CLS[toast.variant]
        }
      >
        <ToastIcon variant={toast.variant} />
        <p className="min-w-0 flex-1 text-sm leading-snug text-neutral-100">
          {toast.message}
        </p>
        <button
          type="button"
          aria-label={dismissLabel}
          onClick={() => dismiss(toast.id)}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-neutral-400 outline-none transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <X size={14} weight="bold" aria-hidden="true" />
        </button>
      </div>
    );
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-4 bottom-[calc(72px+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-6 sm:items-end lg:bottom-6">
        {/* Success / neutral: polite status region. */}
        <div role="status" aria-live="polite" className="flex w-full flex-col items-center gap-2 sm:items-end">
          {successToasts.map(renderToast)}
        </div>
        {/* Errors: assertive alert region so screen readers announce immediately. */}
        <div role="alert" aria-live="assertive" className="flex w-full flex-col items-center gap-2 sm:items-end">
          {errorToasts.map(renderToast)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
