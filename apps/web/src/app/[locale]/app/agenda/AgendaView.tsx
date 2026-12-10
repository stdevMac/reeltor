'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';

export interface AgendaViewingDTO {
  id: string;
  startAtIso: string;
  endAtIso: string;
  status: string;
  outcome: string | null;
  buyerName: string | null;
  listingLabel: string | null;
  conversationId: string | null;
}

const STATUS_TONE: Record<string, string> = {
  pending: 'border-amber-400/30 bg-amber-400/[0.06]',
  confirmed: 'border-sand-300/30 bg-sand-300/[0.07]',
  completed: 'border-emerald-400/25 bg-emerald-400/[0.05]',
  cancelled: 'border-white/[0.06] bg-white/[0.02] opacity-60',
};

export function AgendaView(props: {
  locale: string;
  timezone: string;
  mode: 'week' | 'day';
  anchorIso: string;
  dayStartsIso: string[];
  viewings: AgendaViewingDTO[];
  noShow: { attended: number; noShow: number; rate: number | null };
}) {
  const t = useTranslations('agenda');
  const tv = useTranslations('viewing');
  const [rows, setRows] = useState(props.viewings);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomeError, setOutcomeError] = useState(false);

  const dayKey = useMemo(
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: props.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    [props.timezone],
  );
  const dayLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(props.locale, {
        timeZone: props.timezone,
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }),
    [props.locale, props.timezone],
  );
  const timeLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(props.locale, {
        timeZone: props.timezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
    [props.locale, props.timezone],
  );

  const todayKey = useMemo(() => dayKey.format(new Date()), [dayKey]);

  const byDay = useMemo(() => {
    const map: Record<string, AgendaViewingDTO[]> = {};
    for (const v of rows) {
      const key = dayKey.format(new Date(v.startAtIso));
      (map[key] ??= []).push(v);
    }
    return map;
  }, [rows, dayKey]);

  async function logOutcome(id: string, outcome: 'attended' | 'no_show') {
    setBusy(id);
    setOutcomeError(false);
    try {
      const res = await fetch(`/api/viewings/${id}/outcome`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outcome }),
      });
      if (!res.ok) {
        setOutcomeError(true);
        return;
      }
      const b = await res.json().catch(() => ({}));
      setRows((prev) =>
        prev.map((r) =>
          r.id === id
            ? {
                ...r,
                outcome: b.outcome ?? outcome,
                status: b.status ?? r.status,
              }
            : r,
        ),
      );
    } catch {
      setOutcomeError(true);
    } finally {
      setBusy(null);
    }
  }

  const shift = (deltaDays: number) => {
    const d = new Date(props.anchorIso);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return `?mode=${props.mode}&anchor=${d.toISOString()}`;
  };
  const step = props.mode === 'week' ? 7 : 1;

  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
          {t('title')}
        </h1>
        <div
          data-testid="agenda-noshow"
          className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400"
        >
          {t('noShowRate')}:{' '}
          {props.noShow.rate === null
            ? t('noShowRateEmpty')
            : `${Math.round(props.noShow.rate * 100)}%`}
        </div>
      </div>

      <nav aria-label={t('title')} className="mt-5 flex flex-wrap items-center gap-2">
        <Link href={shift(-step)} className={navBtn}>
          {t('previous')}
        </Link>
        <Link href={`?mode=${props.mode}`} className={navBtn}>
          {t('today')}
        </Link>
        <Link href={shift(step)} className={navBtn}>
          {t('next')}
        </Link>
        <span className="mx-2 h-4 w-px bg-white/10" aria-hidden="true" />
        <Link
          href={`?mode=week&anchor=${props.anchorIso}`}
          className={navBtn}
          aria-current={props.mode === 'week' ? 'page' : undefined}
        >
          {t('week')}
        </Link>
        <Link
          href={`?mode=day&anchor=${props.anchorIso}`}
          className={navBtn}
          aria-current={props.mode === 'day' ? 'page' : undefined}
        >
          {t('day')}
        </Link>
      </nav>

      {outcomeError && (
        <p role="alert" className="mt-4 text-[13px] text-rose-300">
          {tv('error')}
        </p>
      )}

      {rows.length === 0 && (
        <div className="mt-8 max-w-xl rounded-2xl border border-white/[0.06] bg-white/[0.02] p-5">
          <p className="text-[14px] text-neutral-200">{t('empty')}</p>
          <p className="mt-2 text-[13.5px] leading-relaxed text-neutral-400">
            {t('emptyBody')}
          </p>
          <Link
            href={`/${props.locale}/app/availability`}
            className="mt-4 inline-flex min-h-11 items-center rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100"
          >
            {t('emptyCta')}
          </Link>
        </div>
      )}

      {/* Horizontal scroll is confined to this container so the page body never
          scrolls sideways on a phone. */}
      <div className="mt-6 overflow-x-auto">
        <div
          className="grid min-w-[720px] gap-3"
          style={{
            gridTemplateColumns: `repeat(${props.dayStartsIso.length}, minmax(0, 1fr))`,
          }}
        >
          {props.dayStartsIso.map((iso) => {
            const key = dayKey.format(new Date(iso));
            const items = byDay[key] ?? [];
            const isToday = key === todayKey;
            return (
              <div
                key={iso}
                data-testid="agenda-day"
                data-today={isToday || undefined}
                className={
                  'flex min-h-[132px] flex-col rounded-[16px] border p-3 ' +
                  (isToday
                    ? 'border-sand-300/40 bg-sand-300/[0.05]'
                    : 'border-white/[0.06] bg-white/[0.015]')
                }
              >
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-sand-200">
                  {isToday && (
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 rounded-full bg-sand-300"
                    />
                  )}
                  <span>{dayLabel.format(new Date(iso))}</span>
                  {isToday && <span className="sr-only">· {t('today')}</span>}
                </div>
                {items.length === 0 && (
                  <div
                    aria-hidden="true"
                    className="flex flex-1 items-center justify-center text-[12px] text-neutral-600"
                  >
                    —
                  </div>
                )}
                <ul className={items.length ? 'mt-3 space-y-2' : 'hidden'}>
                  {items.map((v) => {
                    const past = new Date(v.startAtIso).getTime() < Date.now();
                    return (
                      <li
                        key={v.id}
                        data-testid={`agenda-viewing-${v.id}`}
                        className={`rounded-[12px] border px-2.5 py-2 ${STATUS_TONE[v.status] ?? STATUS_TONE.pending}`}
                      >
                        <div className="font-mono text-[11px] tracking-[0.1em] text-neutral-300">
                          {timeLabel.format(new Date(v.startAtIso))}
                        </div>
                        <div className="mt-0.5 truncate text-[13.5px] text-neutral-100">
                          {v.buyerName ?? t('unnamedBuyer')}
                        </div>
                        {v.listingLabel && (
                          <div className="truncate text-[12px] text-neutral-400">
                            {v.listingLabel}
                          </div>
                        )}
                        {v.outcome ? (
                          <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-400">
                            {tv(`outcome.${v.outcome}` as 'outcome.attended')}
                          </div>
                        ) : (
                          past &&
                          v.status === 'confirmed' && (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              <button
                                disabled={busy === v.id}
                                onClick={() => logOutcome(v.id, 'attended')}
                                className={chipBtn}
                              >
                                {tv('outcomeAttended')}
                              </button>
                              <button
                                disabled={busy === v.id}
                                onClick={() => logOutcome(v.id, 'no_show')}
                                className={chipBtn}
                              >
                                {tv('outcomeNoShow')}
                              </button>
                            </div>
                          )
                        )}
                        {v.conversationId && (
                          <Link
                            href={`/${props.locale}/app/inbox/${v.conversationId}`}
                            className="mt-1.5 inline-block text-[11.5px] text-sand-100 underline-offset-2 hover:underline"
                          >
                            {t('openConversation')}
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const navBtn =
  'inline-flex min-h-[36px] items-center rounded-full border border-white/12 bg-white/[0.02] px-3.5 py-1.5 text-[12.5px] text-neutral-200 transition hover:border-white/25 hover:bg-white/[0.04] aria-[current=page]:border-sand-300/50 aria-[current=page]:text-sand-100';
const chipBtn =
  'inline-flex min-h-[32px] items-center rounded-full border border-white/15 px-2.5 py-1 text-[11.5px] text-neutral-200 transition hover:bg-white/[0.06] disabled:opacity-40';
