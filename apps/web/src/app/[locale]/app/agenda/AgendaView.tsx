'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useNow } from '@/lib/use-now';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
} from '@/components/app-chrome';

export interface AgendaViewingDTO {
  id: string;
  /** Only the viewing's own agent can act on it. */
  own: boolean;
  startAtIso: string;
  endAtIso: string;
  status: string;
  outcome: string | null;
  buyerName: string | null;
  /** False when the app cannot tell the buyer what the agent decides. */
  buyerTold?: boolean;
  listingLabel: string | null;
  conversationId: string | null;
}

const STATUS_TONE: Record<string, string> = {
  pending: 'border-amber-400/30 bg-amber-400/[0.06]',
  confirmed: 'border-sand-300/30 bg-sand-300/[0.07]',
  completed: 'border-emerald-400/25 bg-emerald-400/[0.05]',
  cancelled: 'border-white/[0.06] bg-white/[0.02] opacity-60',
  declined: 'border-white/[0.06] bg-white/[0.02] opacity-60',
};

export function AgendaView(props: {
  locale: string;
  timezone: string;
  mode: 'week' | 'day';
  anchorIso: string;
  nowIso: string;
  dayStartsIso: string[];
  viewings: AgendaViewingDTO[];
  noShow: { attended: number; noShow: number; rate: number | null };
  /** The agent has weekly hours, so an empty week needs no setup hint. */
  hasHours: boolean;
  /** The next visits after the days on screen. */
  upcoming: Pick<AgendaViewingDTO, 'id' | 'startAtIso' | 'status' | 'buyerName'>[];
}) {
  const t = useTranslations('agenda');
  const tv = useTranslations('viewing');
  const [rows, setRows] = useState(props.viewings);
  // Previous/next/day links only change the query string, so this component
  // stays mounted: adopt the new window's viewings instead of the first ones.
  useEffect(() => setRows(props.viewings), [props.viewings]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<'error' | 'errorPassed' | null>(null);
  const [notTold, setNotTold] = useState(false);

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

  const now = useNow(props.nowIso);
  const todayKey = dayKey.format(now);

  const byDay = useMemo(() => {
    const map: Record<string, AgendaViewingDTO[]> = {};
    for (const v of rows) {
      const key = dayKey.format(new Date(v.startAtIso));
      (map[key] ??= []).push(v);
    }
    return map;
  }, [rows, dayKey]);

  const logOutcome = (id: string, outcome: 'attended' | 'no_show') =>
    post(id, `/api/viewings/${id}/outcome`, { outcome });

  function decide(id: string, action: 'approve' | 'decline' | 'cancel') {
    // The buyer of a confirmed visit is told right away.
    const told = rows.find((r) => r.id === id)?.buyerTold !== false;
    if (action === 'cancel' && !window.confirm(tv(told ? 'cancelConfirm' : 'cancelConfirmNotTold')))
      return;
    void post(id, `/api/viewings/${id}`, { action }).then((done) => setNotTold(Boolean(done) && !told));
  }

  async function post(id: string, url: string, body: Record<string, string>) {
    setBusy(id);
    setError(null);
    setNotTold(false);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(b.error === 'viewing_passed' ? 'errorPassed' : 'error');
        return;
      }
      setRows((prev) =>
        prev.map((r) =>
          r.id === id
            ? {
                ...r,
                outcome: b.outcome ?? body.outcome ?? r.outcome,
                status: b.status ?? r.status,
              }
            : r,
        ),
      );
      return true;
    } catch {
      setError('error');
    } finally {
      setBusy(null);
    }
  }

  const shift = (deltaDays: number) => {
    // Step from midday: the anchor is local midnight, and 7 UTC days after it can
    // be 23:00 of the day before when DST ends, which snaps back to this week.
    const d = new Date(new Date(props.anchorIso).getTime() + 12 * 3_600_000);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return `?mode=${props.mode}&anchor=${d.toISOString()}`;
  };
  const step = props.mode === 'week' ? 7 : 1;

  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50">
          {t('title')}
        </h1>
        <div
          data-testid="agenda-noshow"
          className={`${APP_BADGE} tabular-nums text-neutral-300`}
        >
          <span className="text-neutral-400">{t('noShowRate')}:</span>
          <span className="font-mono text-neutral-100">
            {props.noShow.rate === null
              ? t('noShowRateEmpty')
              : `${Math.round(props.noShow.rate * 100)}%`}
          </span>
        </div>
      </div>

      <nav aria-label={t('title')} className="mt-5 flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center rounded-xl border border-white/[0.08] bg-surface p-1">
          <Link href={shift(-step)} className={navBtn} aria-label={t('previous')}>
            <CaretLeft size={14} weight="bold" aria-hidden="true" />
            <span>{t('previous')}</span>
          </Link>
          <Link href={`?mode=${props.mode}`} className={navBtn}>
            {t('today')}
          </Link>
          <Link href={shift(step)} className={navBtn} aria-label={t('next')}>
            <span>{t('next')}</span>
            <CaretRight size={14} weight="bold" aria-hidden="true" />
          </Link>
        </div>
        <div className="inline-flex items-center rounded-xl border border-white/[0.08] bg-surface p-1">
          <Link
            href={`?mode=week&anchor=${props.anchorIso}`}
            className={modeBtn}
            aria-current={props.mode === 'week' ? 'page' : undefined}
          >
            {t('week')}
          </Link>
          <Link
            href={`?mode=day&anchor=${props.anchorIso}`}
            className={modeBtn}
            aria-current={props.mode === 'day' ? 'page' : undefined}
          >
            {t('day')}
          </Link>
        </div>
      </nav>

      {notTold && (
        <p role="status" className="mt-4 text-sm text-amber-200">
          {tv('buyerNotTold')}
        </p>
      )}

      {error && (
        <p role="alert" className="mt-4 text-sm text-rose-300">
          {tv(error)}
        </p>
      )}

      {rows.length === 0 && (
        <div className={`mt-8 max-w-xl ${APP_CARD}`}>
          <p className="text-sm font-medium text-neutral-100">{t('empty')}</p>
          {!props.hasHours && (
            <>
              <p className="mt-2 text-sm leading-relaxed text-neutral-400">
                {t('emptyBody')}
              </p>
              <Link
                href={`/${props.locale}/app/availability`}
                className={`mt-4 ${APP_BTN_PRIMARY}`}
              >
                {t('emptyCta')}
              </Link>
            </>
          )}
        </div>
      )}

      {props.upcoming.length > 0 && (
        <div data-testid="agenda-upcoming" className={`mt-6 max-w-xl ${APP_CARD}`}>
          <h2 className="text-sm font-medium text-neutral-100">{t('upcoming')}</h2>
          <ul className="mt-2">
            {props.upcoming.map((v) => {
              const start = new Date(v.startAtIso);
              return (
                <li key={v.id}>
                  <Link
                    href={`?mode=${props.mode}&anchor=${v.startAtIso}`}
                    className="flex min-h-11 flex-wrap items-center gap-x-3 rounded-lg text-sm text-neutral-300 transition-colors duration-150 ease-out hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                  >
                    <span className="tabular-nums text-sand-200">
                      {dayLabel.format(start)}, {timeLabel.format(start)}
                    </span>
                    <span>{v.buyerName ?? t('unnamedBuyer')}</span>
                    <span className="text-xs text-neutral-400">
                      {tv(`status.${v.status}` as 'status.pending')}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Horizontal scroll is confined to this container so the page body never
          scrolls sideways on a phone. */}
      <div className="relative mt-6 overflow-x-auto">
        <div
          className={props.dayStartsIso.length > 1 ? 'grid min-w-[980px] gap-3' : 'grid gap-3'}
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
                  'flex min-h-36 flex-col rounded-xl border p-3 ' +
                  (isToday
                    ? 'border-sand-300/40 bg-sand-300/[0.06]'
                    : 'border-white/[0.08] bg-surface')
                }
              >
                <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.06] pb-2 text-xs font-medium tabular-nums text-sand-200">
                  <span>{dayLabel.format(new Date(iso))}</span>
                  {isToday && (
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 rounded-full bg-sand-300"
                    />
                  )}
                  {isToday && <span className="sr-only">· {t('today')}</span>}
                </div>
                {items.length === 0 && (
                  <div
                    aria-hidden="true"
                    className="flex flex-1 items-center justify-center text-xs text-neutral-400"
                  >
                    —
                  </div>
                )}
                <ul className={items.length ? 'mt-3 space-y-2' : 'hidden'}>
                  {items.map((v) => {
                    const past = new Date(v.startAtIso).getTime() < now;
                    return (
                      <li
                        key={v.id}
                        data-testid={`agenda-viewing-${v.id}`}
                        className={`rounded-lg border px-2.5 py-2 ${STATUS_TONE[v.status] ?? STATUS_TONE.pending}`}
                      >
                        <div className="font-mono text-xs tabular-nums text-neutral-300">
                          {timeLabel.format(new Date(v.startAtIso))}
                        </div>
                        <div className="mt-0.5 truncate text-sm font-medium text-neutral-100">
                          {v.buyerName ?? t('unnamedBuyer')}
                        </div>
                        {v.listingLabel && (
                          <div className="truncate text-xs text-neutral-400">
                            {v.listingLabel}
                          </div>
                        )}
                        {!v.outcome && (
                          <div className="mt-1 text-xs text-neutral-400">
                            {tv(`status.${v.status}` as 'status.pending')}
                          </div>
                        )}
                        {v.own && !past && v.status === 'pending' && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              disabled={busy === v.id}
                              onClick={() => decide(v.id, 'approve')}
                              className={chipBtn}
                            >
                              {tv('approve')}
                            </button>
                            <button
                              disabled={busy === v.id}
                              onClick={() => decide(v.id, 'decline')}
                              className={chipBtn}
                            >
                              {tv('decline')}
                            </button>
                          </div>
                        )}
                        {v.own && !past && v.status === 'confirmed' && (
                          <div className="mt-2">
                            <button
                              disabled={busy === v.id}
                              onClick={() => decide(v.id, 'cancel')}
                              className={chipBtn}
                            >
                              {tv('cancel')}
                            </button>
                          </div>
                        )}
                        {v.outcome ? (
                          <div className="mt-1.5 text-xs font-medium text-neutral-400">
                            {tv(`outcome.${v.outcome}` as 'outcome.attended')}
                          </div>
                        ) : (
                          past &&
                          v.own &&
                          v.status === 'confirmed' && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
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
                            className="mt-1.5 inline-block max-w-full break-words text-xs font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 rounded"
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
  'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40';
const modeBtn =
  'inline-flex min-h-9 items-center rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 aria-[current=page]:border-white/[0.08] aria-[current=page]:bg-surface-elevated aria-[current=page]:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40';
const chipBtn =
  `${APP_BTN_SECONDARY} min-h-8 px-2.5 py-1 text-xs`;
