'use client';

import { useState } from 'react';
import Link from 'next/link';
import { LISTING_CARD, LISTING_EYEBROW } from '@/components/public/listing-chrome';

export function ManageViewing(props: {
  token: string;
  whenText: string;
  listingLabel: string | null;
  rescheduleHref: string | null;
  labels: {
    manageTitle: string;
    manageCancel: string;
    manageCancelConfirm: string;
    manageCancelled: string;
    manageReschedule: string;
    manageWhen: string;
    manageWhere: string;
    manageCancelError: string;
  };
}) {
  const [cancelled, setCancelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function cancel() {
    if (!window.confirm(props.labels.manageCancelConfirm)) return;
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/public/viewings/${props.token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      setCancelled(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={LISTING_CARD}>
      <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50 sm:text-3xl">
        {props.labels.manageTitle}
      </h1>
      <dl className="mt-5 space-y-3 text-sm">
        <div>
          <dt className={LISTING_EYEBROW}>
            {props.labels.manageWhen}
          </dt>
          <dd className="mt-1 font-mono tabular-nums text-neutral-100">{props.whenText}</dd>
        </div>
        {props.listingLabel && (
          <div>
            <dt className={LISTING_EYEBROW}>
              {props.labels.manageWhere}
            </dt>
            <dd className="mt-1 text-neutral-100">{props.listingLabel}</dd>
          </div>
        )}
      </dl>

      {cancelled ? (
        <p className="mt-6 text-sm text-neutral-300">
          {props.labels.manageCancelled}
        </p>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={cancel}
          className="mt-6 inline-flex min-h-11 items-center rounded-full border border-white/[0.14] bg-surface-elevated px-5 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.24] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 disabled:opacity-40"
        >
          {props.labels.manageCancel}
        </button>
      )}

      {error && (
        <p className="mt-3 text-xs text-rose-300">
          {props.labels.manageCancelError}
        </p>
      )}

      {props.rescheduleHref && (
        <div className="mt-4">
          <Link
            href={props.rescheduleHref}
            className="inline-flex min-h-11 items-center text-sm font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            {props.labels.manageReschedule}
          </Link>
        </div>
      )}
    </div>
  );
}
