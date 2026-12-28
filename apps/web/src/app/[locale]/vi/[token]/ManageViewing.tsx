'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  buildGoogleCalendarUrl,
  buildIcsContent,
  buildIcsDataUri,
} from '@/lib/calendar-links';
import { LISTING_CARD, LISTING_EYEBROW } from '@/components/public/listing-chrome';

export function ManageViewing(props: {
  viewingId: string;
  token: string;
  /** Whether the agent has confirmed yet. */
  statusText?: string;
  whenText: string;
  listingLabel: string | null;
  rescheduleHref: string | null;
  startAtIso?: string;
  endAtIso?: string;
  waUrl?: string | null;
  /** The viewing already started: the API refuses to cancel it. */
  past?: boolean;
  labels: {
    manageTitle: string;
    manageCancel: string;
    manageCancelConfirm: string;
    manageCancelled: string;
    manageReschedule: string;
    manageRescheduleConfirm?: string;
    manageRescheduling?: string;
    manageWhen: string;
    manageWhere: string;
    manageCancelError: string;
    addToGoogleCalendar?: string;
    downloadIcs?: string;
    whatsappCta?: string;
    viewingEventTitle?: string;
  };
}) {
  const router = useRouter();
  const [cancelled, setCancelled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [error, setError] = useState(false);

  async function cancelViewing(): Promise<boolean> {
    const res = await fetch(`/api/public/viewings/${props.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' }),
    });
    if (!res.ok) {
      setError(true);
      return false;
    }
    setCancelled(true);
    return true;
  }

  async function cancel() {
    if (!window.confirm(props.labels.manageCancelConfirm)) return;
    setBusy(true);
    setError(false);
    try {
      await cancelViewing();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function reschedule() {
    if (!props.rescheduleHref) return;
    if (
      !window.confirm(
        props.labels.manageRescheduleConfirm ??
          props.labels.manageCancelConfirm,
      )
    ) {
      return;
    }
    setRescheduling(true);
    setError(false);
    try {
      const ok = await cancelViewing();
      if (ok) {
        router.push(props.rescheduleHref);
      }
    } catch {
      setError(true);
    } finally {
      setRescheduling(false);
    }
  }

  const eventTitle = props.listingLabel
    ? `${props.labels.viewingEventTitle ?? 'Property viewing'}: ${props.listingLabel}`
    : (props.labels.viewingEventTitle ?? 'Property viewing');
  const calendarInput =
    !cancelled && !props.past && props.startAtIso && props.endAtIso
      ? {
          title: eventTitle,
          startAtIso: props.startAtIso,
          endAtIso: props.endAtIso,
          location: props.listingLabel,
          // The booking page's: the calendar updates that event.
          uid: `viewing-${props.viewingId}@calendar`,
        }
      : null;
  const googleCalendarHref = calendarInput
    ? buildGoogleCalendarUrl(calendarInput)
    : null;
  const icsDataUri = calendarInput
    ? buildIcsDataUri(buildIcsContent(calendarInput))
    : null;

  return (
    <div className={LISTING_CARD}>
      <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50 sm:text-3xl">
        {props.labels.manageTitle}
      </h1>
      {props.statusText && !cancelled && !props.past && (
        <p className="mt-2 text-sm text-neutral-300">{props.statusText}</p>
      )}
      <dl className="mt-5 space-y-3 text-sm">
        <div>
          <dt className={LISTING_EYEBROW}>{props.labels.manageWhen}</dt>
          <dd className="mt-1 font-mono tabular-nums text-neutral-100">
            {props.whenText}
          </dd>
        </div>
        {props.listingLabel && (
          <div>
            <dt className={LISTING_EYEBROW}>{props.labels.manageWhere}</dt>
            <dd className="mt-1 text-neutral-100">{props.listingLabel}</dd>
          </div>
        )}
      </dl>

      {(googleCalendarHref || icsDataUri) && (
        <div className="mt-5 flex flex-wrap gap-2">
          {googleCalendarHref && (
            <a
              href={googleCalendarHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-white/[0.12] bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {props.labels.addToGoogleCalendar ?? 'Add to Google Calendar'}
            </a>
          )}
          {icsDataUri && (
            <a
              href={icsDataUri}
              download="viewing.ics"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/[0.12] bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {props.labels.downloadIcs ?? 'Download .ics'}
            </a>
          )}
        </div>
      )}

      {props.waUrl && (
        <div className="mt-4">
          <a
            href={props.waUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-5 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            {props.labels.whatsappCta ?? 'Message on WhatsApp'}
          </a>
        </div>
      )}

      {cancelled ? (
        <p className="mt-6 text-sm text-neutral-300">
          {props.labels.manageCancelled}
        </p>
      ) : props.past ? null : (
        <button
          type="button"
          disabled={busy || rescheduling}
          onClick={cancel}
          className="mt-6 inline-flex min-h-11 items-center rounded-full border border-white/[0.14] bg-surface-elevated px-5 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.24] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 disabled:opacity-40"
        >
          {props.labels.manageCancel}
        </button>
      )}

      {error && (
        <p role="alert" className="mt-3 text-xs text-rose-300">
          {props.labels.manageCancelError}
        </p>
      )}

      {props.rescheduleHref && (
        <div className="mt-4">
          {cancelled || props.past ? (
            <Link
              href={props.rescheduleHref}
              className="inline-flex min-h-11 items-center text-sm font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {props.labels.manageReschedule}
            </Link>
          ) : (
            <button
              type="button"
              disabled={busy || rescheduling}
              onClick={reschedule}
              className="inline-flex min-h-11 items-center text-sm font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 disabled:opacity-40"
            >
              {rescheduling
                ? (props.labels.manageRescheduling ?? 'Cancelling…')
                : props.labels.manageReschedule}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
