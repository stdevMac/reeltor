'use client';

import { useEffect, useState } from 'react';
import { saveOverridesAction } from './_actions';
import { localDateYmd } from '@/lib/day-range';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_INPUT,
} from '@/components/app-chrome';

export interface OverrideRow {
  localDate: string;
  kind: 'block' | 'open';
  startMinute: number | null;
  endMinute: number | null;
  label: string | null;
}

function minutesToTime(m: number | null): string {
  if (m === null) return '';
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function timeToMinutes(t: string): number | null {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export function OverridesEditor(props: {
  locale: string;
  timezone: string;
  initial: OverrideRow[];
  holidayPresets: OverrideRow[];
  /** Every change, so the page's own Save button stores the dates too. */
  onEdit?: (rows: OverrideRow[]) => void;
  labels: {
    dateOverrides: string;
    dateOverridesHint: string;
    addOverride: string;
    overrideWholeDay: string;
    overrideLabel: string;
    overrideDate: string;
    addHolidays: string;
    holidaysUnavailable: string;
    overrideRemove: string;
    overridesSaved: string;
    overridesSaveError: string;
    from: string;
    to: string;
    saveButton: string;
    saving: string;
  };
}) {
  const [rows, setRows] = useState<OverrideRow[]>(props.initial);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);

  const { initial, onEdit } = props;
  useEffect(() => {
    if (rows !== initial) onEdit?.(rows);
    // The first rows are what is stored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  function addRow() {
    const today = localDateYmd(props.timezone);
    setRows((r) => [
      ...r,
      {
        localDate: today,
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: null,
      },
    ]);
    setSaved(false);
  }

  function addHolidays() {
    const existing = new Set(rows.map((r) => r.localDate));
    const extra = props.holidayPresets.filter((h) => !existing.has(h.localDate));
    if (extra.length === 0) return;
    setRows((r) => [...r, ...extra]);
    setSaved(false);
  }

  function update(i: number, patch: Partial<OverrideRow>) {
    setRows((r) => r.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
    setSaved(false);
  }

  function remove(i: number) {
    setRows((r) => r.filter((_, idx) => idx !== i));
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError(false);
    setSaved(false);
    try {
      const res = await saveOverridesAction({
        locale: props.locale,
        overrides: rows,
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-10 border-t border-white/[0.08] pt-8" data-testid="overrides-editor">
      <h2 className="font-display text-xl font-semibold tracking-tight text-neutral-50">
        {props.labels.dateOverrides}
      </h2>
      <p className="mt-1 text-sm text-neutral-400">
        {props.labels.dateOverridesHint}
      </p>

      <ul className="mt-4 space-y-3">
        {rows.map((row, i) => {
          const wholeDay = row.startMinute === null && row.endMinute === null;
          return (
            <li
              // Not the date: typing it would replace the field mid-word.
              key={i}
              data-testid="override-row"
              className="flex flex-wrap items-end gap-3 rounded-xl border border-white/[0.08] bg-surface p-3"
            >
              <label className="flex flex-col gap-1 text-xs font-medium text-neutral-400">
                {props.labels.overrideDate}
                <input
                  type="date"
                  value={row.localDate}
                  onChange={(e) => update(i, { localDate: e.target.value })}
                  className={`${APP_INPUT} w-auto tabular-nums`}
                />
              </label>
              <label className="flex min-h-10 items-center gap-2 text-xs font-medium text-neutral-300">
                <input
                  type="checkbox"
                  checked={wholeDay}
                  onChange={(e) =>
                    update(
                      i,
                      e.target.checked
                        ? { startMinute: null, endMinute: null }
                        : { startMinute: 9 * 60, endMinute: 18 * 60 },
                    )
                  }
                  className="h-4 w-4 rounded border-white/20 bg-surface-elevated accent-sand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                />
                {props.labels.overrideWholeDay}
              </label>
              {!wholeDay && (
                <>
                  <label className="flex flex-col gap-1 text-xs font-medium text-neutral-400">
                    {props.labels.from}
                    <input
                      type="time"
                      value={minutesToTime(row.startMinute)}
                      onChange={(e) =>
                        update(i, { startMinute: timeToMinutes(e.target.value) })
                      }
                      className={`${APP_INPUT} w-auto tabular-nums`}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-medium text-neutral-400">
                    {props.labels.to}
                    <input
                      type="time"
                      value={minutesToTime(row.endMinute)}
                      onChange={(e) =>
                        update(i, { endMinute: timeToMinutes(e.target.value) })
                      }
                      className={`${APP_INPUT} w-auto tabular-nums`}
                    />
                  </label>
                </>
              )}
              <label className="flex min-w-[140px] flex-1 flex-col gap-1 text-xs font-medium text-neutral-400">
                {props.labels.overrideLabel}
                <input
                  type="text"
                  value={row.label ?? ''}
                  onChange={(e) =>
                    update(i, { label: e.target.value || null })
                  }
                  className={APP_INPUT}
                />
              </label>
              <button
                type="button"
                onClick={() => remove(i)}
                className={`${APP_BTN_SECONDARY} min-h-9 px-3 py-1.5 text-xs text-neutral-300`}
              >
                {props.labels.overrideRemove}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={addRow}
          className={APP_BTN_SECONDARY}
        >
          {props.labels.addOverride}
        </button>
        <button
          type="button"
          onClick={addHolidays}
          disabled={props.holidayPresets.length === 0}
          title={
            props.holidayPresets.length === 0
              ? props.labels.holidaysUnavailable
              : undefined
          }
          className={APP_BTN_SECONDARY}
        >
          {props.labels.addHolidays}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={save}
          className={APP_BTN_PRIMARY}
        >
          {busy ? props.labels.saving : props.labels.saveButton}
        </button>
      </div>
      {saved && (
        <p className="mt-2 text-sm text-emerald-300">
          {props.labels.overridesSaved}
        </p>
      )}
      {error && (
        <p className="mt-2 text-sm text-rose-300">{props.labels.overridesSaveError}</p>
      )}
    </section>
  );
}
