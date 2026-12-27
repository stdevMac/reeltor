'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from '@phosphor-icons/react';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

const STORAGE_PREFIX = 'reeltor:create-team-dismissed:';

export function CreateTeamBanner({
  userId,
  teamHref,
  labels,
}: {
  userId: string;
  teamHref: string;
  labels: {
    title: string;
    body: string;
    cta: string;
    dismiss: string;
  };
}) {
  const storageKey = `${STORAGE_PREFIX}${userId}`;
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(storageKey) === '1') {
        setDismissed(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [storageKey]);

  if (dismissed) return null;

  const onDismiss = () => {
    try {
      window.localStorage.setItem(storageKey, '1');
    } catch {
      // ignore storage errors
    }
    setDismissed(true);
  };

  return (
    <div
      data-testid="create-team-prompt"
      className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-sand-300/20 bg-surface px-5 py-4"
    >
      <div className="min-w-0">
        <p className="font-medium text-neutral-100">{labels.title}</p>
        <p className="mt-1 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
          {labels.body}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Link
          href={teamHref}
          className={`${APP_BTN_SECONDARY} shrink-0 whitespace-nowrap border-sand-300/35 text-sand-100 hover:border-sand-300/55`}
        >
          {labels.cta}
        </Link>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={labels.dismiss}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          <X size={14} weight="bold" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
