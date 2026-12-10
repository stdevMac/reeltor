'use client';

/**
 * Polls the async URL-import scrape status. The scrape runs in the worker, so
 * the new-listing page first renders with the import `pending`; this component
 * polls /api/listings/import-from-url/[id]/status and calls router.refresh()
 * once it resolves — re-rendering the page server-side so a succeeded import
 * pre-fills the form (and a failure surfaces its localized reason).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CircleNotch } from '@phosphor-icons/react';

interface StatusResponse {
  status: 'pending' | 'succeeded' | 'failed' | null;
  photoStatus: string | null;
  error: string | null;
  failureCode?: string | null;
}

// Stop polling after this long and show a timeout message. The worker bounds
// each scrape to ~2.5 min (150s ScrapingBee timeout inside a 5-min job lock),
// so a pending row that hasn't resolved by 3 min means something upstream is
// wedged — never leave the user staring at an infinite spinner.
const POLL_INTERVAL_MS = 2_000;
const MAX_POLL_MS = 180_000;

export type ImportReasonLabels = Record<string, string> & { unknown: string };

export function ImportStatus({
  importId,
  label,
  timeoutLabel,
  reasonLabels,
}: {
  importId: string;
  label: string;
  timeoutLabel: string;
  reasonLabels: ImportReasonLabels;
}) {
  const router = useRouter();
  const [done, setDone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [failureReason, setFailureReason] = useState<string | null>(null);
  const doneRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);

  const poll = useCallback(async () => {
    if (doneRef.current) return;
    try {
      const res = await fetch(`/api/listings/import-from-url/${importId}/status`);
      if (!res.ok) return;
      const data = (await res.json()) as StatusResponse;
      if (data.status === 'failed') {
        doneRef.current = true;
        // Unknown/absent codes fall back rather than rendering a raw key.
        const code = data.failureCode ?? 'unknown';
        setFailureReason(reasonLabels[code] ?? reasonLabels.unknown);
        router.refresh();
        return;
      }
      if (data.status === 'succeeded') {
        doneRef.current = true;
        setDone(true);
        router.refresh();
      }
    } catch {
      // transient network hiccup — keep polling
    }
  }, [importId, router, reasonLabels]);

  useEffect(() => {
    if (doneRef.current) return;
    // Anchor the deadline on first mount. performance.now avoids any Date
    // mocking concerns and is monotonic.
    if (startedAtRef.current === null) startedAtRef.current = performance.now();
    const id = setInterval(() => {
      if (
        startedAtRef.current !== null &&
        performance.now() - startedAtRef.current > MAX_POLL_MS
      ) {
        doneRef.current = true;
        setTimedOut(true);
        clearInterval(id);
        return;
      }
      void poll();
    }, POLL_INTERVAL_MS);
    void poll();
    return () => clearInterval(id);
  }, [poll]);

  if (failureReason) {
    return (
      <div
        role="alert"
        className="mt-4 rounded-xl border surface-error px-4 py-3 text-sm"
      >
        {failureReason}
      </div>
    );
  }
  if (done) return null;
  if (timedOut) {
    return (
      <div
        role="alert"
        className="mt-4 rounded-xl border surface-error px-4 py-3 text-sm"
      >
        {timeoutLabel}
      </div>
    );
  }
  return (
    <div
      role="status"
      className="mt-4 flex items-center gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3"
    >
      <CircleNotch
        size={16}
        weight="bold"
        aria-hidden="true"
        className="animate-spin text-sand-200 motion-reduce:animate-none"
      />
      <p className="text-sm text-neutral-300">{label}</p>
    </div>
  );
}
