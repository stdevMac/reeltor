'use client';

import { useState } from 'react';
import Link from 'next/link';
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';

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
    <div className="rounded-[16px] border border-white/[0.08] bg-white/[0.02] p-6">
      <h1 className="font-display text-[28px] font-semibold tracking-tight text-neutral-50">
        {props.labels.manageTitle}
      </h1>
      <dl className="mt-5 space-y-3 text-[14px]">
        <div>
          <dt className={LISTING_EYEBROW}>
            {props.labels.manageWhen}
          </dt>
          <dd className="mt-1 text-neutral-100">{props.whenText}</dd>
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
        <p className="mt-6 text-[14px] text-neutral-300">
          {props.labels.manageCancelled}
        </p>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={cancel}
          className="mt-6 inline-flex min-h-[44px] items-center rounded-full border border-white/15 px-4 text-[14px] text-neutral-100 disabled:opacity-40"
        >
          {props.labels.manageCancel}
        </button>
      )}

      {error && (
        <p className="mt-3 text-[13px] text-rose-300">
          {props.labels.manageCancelError}
        </p>
      )}

      {props.rescheduleHref && (
        <Link
          href={props.rescheduleHref}
          className="mt-4 inline-block text-[13.5px] text-sand-100 underline-offset-2 hover:underline"
        >
          {props.labels.manageReschedule}
        </Link>
      )}
    </div>
  );
}
