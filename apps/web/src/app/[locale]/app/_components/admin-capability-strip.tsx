'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { SlidersHorizontal, X } from '@phosphor-icons/react';

function dismissKey(userId: string): string {
  return `reeltor:admin-capability-strip-dismissed:${userId}`;
}

export function AdminCapabilityStrip({
  locale,
  userId,
  summary,
  configureLabel,
  dismissLabel,
}: {
  locale: string;
  userId: string;
  summary: string;
  configureLabel: string;
  dismissLabel: string;
}) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(dismissKey(userId)) === '1') {
        setDismissed(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [userId]);

  if (dismissed) return null;

  function onDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(dismissKey(userId), '1');
    } catch {
      // ignore
    }
  }

  return (
    <div
      data-testid="admin-capability-strip"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.045] px-4 py-2.5 text-[12.5px] text-emerald-100"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full bg-emerald-300"
        />
        <span className="truncate font-medium">{summary}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href={`/${locale}/app/settings?tab=integrations`}
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-emerald-400/10 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.12em] text-emerald-100 transition hover:bg-emerald-400/20"
        >
          <SlidersHorizontal size={12} weight="bold" aria-hidden="true" />
          {configureLabel}
        </Link>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-emerald-200/70 transition hover:bg-white/10 hover:text-emerald-100"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
