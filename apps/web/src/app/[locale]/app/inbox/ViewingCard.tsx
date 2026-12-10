'use client';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

interface ViewingDTO {
  id: string;
  status: string;
  startAt: string;
  buyerName: string | null;
  outcome?: string | null;
}

export function ViewingCard(props: { viewing: ViewingDTO; timezone: string }) {
  const [status, setStatus] = useState(props.viewing.status);
  const [outcome, setOutcome] = useState<string | null>(props.viewing.outcome ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const isPast = new Date(props.viewing.startAt).getTime() < Date.now();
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
    if (action === 'cancel' && !window.confirm(t('cancelConfirm'))) return;
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/viewings/${props.viewing.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const b = await res.json().catch(() => ({}));
      if (b.status) setStatus(b.status);
    } catch {
      // Network failure — surface feedback rather than silently leaving the
      // buttons disabled with no result.
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function logOutcome(value: 'attended' | 'no_show') {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(`/api/viewings/${props.viewing.id}/outcome`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outcome: value }),
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const b = await res.json().catch(() => ({}));
      if (b.outcome) setOutcome(b.outcome);
      if (b.status) setStatus(b.status);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="my-2 rounded-lg border border-white/[0.08] bg-white/[0.03] p-3">
      <div className="text-sm font-medium text-neutral-100">
        {t('request')}
        {props.viewing.buyerName ? ` · ${props.viewing.buyerName}` : ''}
      </div>
      <div className="text-sm text-neutral-400">{fmt(props.viewing.startAt)}</div>
      {status === 'pending' ? (
        <div className="mt-2 flex gap-2">
          <button
            disabled={busy}
            onClick={() => act('approve')}
            className="inline-flex min-h-[44px] items-center justify-center rounded bg-sand-200 px-3 py-1 text-sm font-medium text-neutral-950 transition hover:bg-sand-100 disabled:opacity-40"
          >
            {t('approve')}
          </button>
          <button
            disabled={busy}
            onClick={() => act('decline')}
            className="inline-flex min-h-[44px] items-center justify-center rounded border border-white/15 px-3 py-1 text-sm text-neutral-200 transition hover:bg-white/[0.05] disabled:opacity-40"
          >
            {t('decline')}
          </button>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <span className="text-xs uppercase tracking-wide text-neutral-400">
            {t(`status.${status}` as 'status.pending')}
          </span>
          {status === 'confirmed' && (
            <button
              disabled={busy}
              onClick={() => act('cancel')}
              className="inline-flex min-h-[44px] items-center justify-center rounded border border-white/15 px-3 py-1 text-sm text-neutral-200 transition hover:bg-white/[0.05] disabled:opacity-40"
            >
              {t('cancel')}
            </button>
          )}
        </div>
      )}
      {status === 'confirmed' && isPast && !outcome && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-neutral-400">{t('outcomeQuestion')}</span>
          <button
            disabled={busy}
            onClick={() => logOutcome('attended')}
            className="inline-flex min-h-[44px] items-center justify-center rounded border border-white/15 px-3 py-1 text-sm text-neutral-200 transition hover:bg-white/[0.05] disabled:opacity-40"
          >
            {t('outcomeAttended')}
          </button>
          <button
            disabled={busy}
            onClick={() => logOutcome('no_show')}
            className="inline-flex min-h-[44px] items-center justify-center rounded border border-white/15 px-3 py-1 text-sm text-neutral-200 transition hover:bg-white/[0.05] disabled:opacity-40"
          >
            {t('outcomeNoShow')}
          </button>
        </div>
      )}
      {outcome && (
        <div className="mt-1 text-xs uppercase tracking-wide text-neutral-400">
          {t(`outcome.${outcome}` as 'outcome.attended')}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {t('error')}
        </p>
      )}
    </div>
  );
}
