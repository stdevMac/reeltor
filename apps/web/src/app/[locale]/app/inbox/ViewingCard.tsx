'use client';
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useNow } from '@/lib/use-now';
import { APP_BTN_PRIMARY, APP_BTN_SECONDARY, APP_PANEL } from '@/components/app-chrome';

interface ViewingDTO {
  id: string;
  status: string;
  startAt: string;
  buyerName: string | null;
  outcome?: string | null;
  /** False when the app cannot tell the buyer what the agent decides. */
  buyerTold?: boolean;
}

export function ViewingCard(props: {
  viewing: ViewingDTO;
  timezone: string;
  nowIso: string;
  readOnly?: boolean;
  /** The teammate whose calendar the visit is on. Only they can act on it. */
  heldBy?: string | null;
}) {
  const readOnly = props.readOnly || Boolean(props.heldBy);
  const [status, setStatus] = useState(props.viewing.status);
  const [outcome, setOutcome] = useState<string | null>(props.viewing.outcome ?? null);
  const [busy, setBusy] = useState(false);
  // The thread polls router.refresh(); adopt a buyer cancel or an expiry that
  // landed while the card was open.
  useEffect(() => setStatus(props.viewing.status), [props.viewing.status]);
  useEffect(
    () => setOutcome(props.viewing.outcome ?? null),
    [props.viewing.outcome],
  );
  const [error, setError] = useState<'error' | 'errorPassed' | null>(null);
  const told = props.viewing.buyerTold !== false;
  const [notTold, setNotTold] = useState(false);
  const isPast = new Date(props.viewing.startAt).getTime() < useNow(props.nowIso);
  const t = useTranslations('viewing');
  // Format the viewing date in the agent's page locale, not the browser/system
  // locale (`undefined` rendered English "Mon, Jun 8" for an es-AR/pt-BR agent).
  const locale = useLocale();
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: props.timezone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));

  async function act(action: 'approve' | 'decline' | 'cancel') {
    // Cancelling a CONFIRMED viewing messages the buyer immediately, so it gets
    // a confirm step. Approve/decline are the normal triage flow and do not.
    if (action === 'cancel' && !window.confirm(t(told ? 'cancelConfirm' : 'cancelConfirmNotTold')))
      return;
    setBusy(true);
    setError(null);
    setNotTold(false);
    try {
      const res = await fetch(`/api/viewings/${props.viewing.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        setError(b.error === 'viewing_passed' ? 'errorPassed' : 'error');
        return;
      }
      const b = await res.json().catch(() => ({}));
      if (b.status) setStatus(b.status);
      setNotTold(!told);
    } catch {
      // Network failure — surface feedback rather than silently leaving the
      // buttons disabled with no result.
      setError('error');
    } finally {
      setBusy(false);
    }
  }

  async function logOutcome(value: 'attended' | 'no_show') {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/viewings/${props.viewing.id}/outcome`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outcome: value }),
      });
      if (!res.ok) {
        setError('error');
        return;
      }
      const b = await res.json().catch(() => ({}));
      if (b.outcome) setOutcome(b.outcome);
      if (b.status) setStatus(b.status);
    } catch {
      setError('error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`my-2 ${APP_PANEL} p-3`}>
      <div className="text-sm font-medium text-neutral-100">
        {t('request')}
        {props.viewing.buyerName ? ` · ${props.viewing.buyerName}` : ''}
      </div>
      <div className="text-sm tabular-nums text-neutral-400">{fmt(props.viewing.startAt)}</div>
      {status === 'pending' && !readOnly ? (
        <div className="mt-2 flex gap-2">
          <button
            disabled={busy}
            onClick={() => act('approve')}
            className={`${APP_BTN_PRIMARY} min-h-11 px-3 py-1`}
          >
            {t('approve')}
          </button>
          <button
            disabled={busy}
            onClick={() => act('decline')}
            className={`${APP_BTN_SECONDARY} min-h-11 px-3 py-1`}
          >
            {t('decline')}
          </button>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <span className="text-xs font-medium text-neutral-400">
            {t(`status.${status}` as 'status.pending')}
          </span>
          {status === 'confirmed' && !isPast && !readOnly && (
            <button
              disabled={busy}
              onClick={() => act('cancel')}
              className={`${APP_BTN_SECONDARY} min-h-11 px-3 py-1`}
            >
              {t('cancel')}
            </button>
          )}
        </div>
      )}
      {status === 'confirmed' && isPast && !outcome && !readOnly && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-neutral-400">{t('outcomeQuestion')}</span>
          <button
            disabled={busy}
            onClick={() => logOutcome('attended')}
            className={`${APP_BTN_SECONDARY} min-h-11 px-3 py-1`}
          >
            {t('outcomeAttended')}
          </button>
          <button
            disabled={busy}
            onClick={() => logOutcome('no_show')}
            className={`${APP_BTN_SECONDARY} min-h-11 px-3 py-1`}
          >
            {t('outcomeNoShow')}
          </button>
        </div>
      )}
      {outcome && (
        <div className="mt-1 text-xs font-medium text-neutral-400">
          {t(`outcome.${outcome}` as 'outcome.attended')}
        </div>
      )}
      {props.heldBy && (
        <p className="mt-1 text-xs text-neutral-400">{t('heldBy', { name: props.heldBy })}</p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-rose-300">
          {t(error)}
        </p>
      )}
      {notTold && (
        <p role="status" className="mt-2 text-xs text-amber-200">
          {t('buyerNotTold')}
        </p>
      )}
    </div>
  );
}
