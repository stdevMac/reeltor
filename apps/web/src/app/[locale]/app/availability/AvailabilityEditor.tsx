'use client';

import { useMemo, useState } from 'react';
import { Select, selectCls } from '@/components/select';
import { saveAvailabilityAction } from './_actions';
import { saveAvailabilityErrorLabel } from './_save-error';
import { TimezoneForm } from './_components/timezone-form';
import { OverridesEditor, type OverrideRow } from './OverridesEditor';
import { generateCalendarFeedTokenAction } from './_actions';
import { APP_EYEBROW } from '@/components/app-chrome';

const DAY_INDICES = [0, 1, 2, 3, 4, 5, 6];

type W = { weekday: number; startMinute: number; endMinute: number };
type Settings = {
  slotLengthMin: number;
  bufferMin: number;
  minNoticeHours: number;
  horizonDays: number;
  holdExpiryHours: number;
  reminderLeadMin: number;
  bookingsEnabledDefault: boolean;
};

type Labels = {
  title: string;
  description: string;
  timezoneNote: string;
  weeklyWindows: string;
  bookingsEnabled: string;
  bookingsEnabledHint: string;
  bookingsDisabledWarning: string;
  emptyWindows: string;
  addWindow: string;
  day: string;
  from: string;
  to: string;
  remove: string;
  bookingRules: string;
  bookingRulesHint: string;
  slotLength: string;
  slotLengthHint: string;
  buffer: string;
  bufferHint: string;
  minNotice: string;
  minNoticeHint: string;
  horizon: string;
  horizonHint: string;
  holdExpiry: string;
  holdExpiryHint: string;
  reminderLead: string;
  reminderLeadHint: string;
  saveButton: string;
  saving: string;
  saved: string;
  saveError: string;
  saveErrorUnauthorized: string;
  saveErrorInvalidWindows: string;
  saveErrorInvalidSettings: string;
  /** Inline error on a window whose end time is at or before its start. */
  windowEndBeforeStart: string;
  timezoneUnsetWarning?: string;
  timezoneUseDetected?: string;
  timezoneHint: string;
  timezoneSave: string;
  timezoneSaving: string;
  timezoneSaved: string;
  timezoneInvalid: string;
  timezoneUnauthorized: string;
  timezoneError: string;
  days: string[];
  dateOverrides?: string;
  dateOverridesHint?: string;
  addOverride?: string;
  overrideWholeDay?: string;
  overrideLabel?: string;
  addHolidays?: string;
  holidaysUnavailable?: string;
  overrideRemove?: string;
  overridesSaved?: string;
  overrideDate?: string;
  overridesSaveError?: string;
  calendarFeed?: string;
  calendarFeedHint?: string;
  calendarFeedGenerate?: string;
  calendarFeedRegenerate?: string;
  calendarFeedCopied?: string;
  calendarFeedCopy?: string;
};


const inputCls =
  // RESP (mobile audit #13): visible focus-visible ring (outline-none alone left
  // no focus indicator). Matches the shared inputCls/selectCls treatment.
  'w-full rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-[14.5px] text-neutral-100 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

export function AvailabilityEditor(props: {
  timezone: string;
  locale: string;
  timezones: readonly string[];
  /** One server-derived instant keeps offset labels identical during hydration. */
  timezoneLabelTimestamp: number;
  initialSettings: Settings;
  initialWindows: W[];
  labels: Labels;
  initialOverrides?: OverrideRow[];
  holidayPresets?: OverrideRow[];
  calendarFeedUrl?: string | null;
}) {
  const [windows, setWindows] = useState<W[]>(props.initialWindows);
  const [settings, setSettings] = useState<Settings>(props.initialSettings);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null,
  );
  // Booking rules are advanced + ship with sensible DB defaults — most agents
  // only set their weekly windows. Keep them behind a disclosure so the page's
  // primary job (when am I free?) isn't drowned in six numeric knobs.
  const [showAdvanced, setShowAdvanced] = useState(false);

  const { labels } = props;

  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };

  function updateWindow(i: number, patch: Partial<W>) {
    setWindows((prev) =>
      prev.map((w, idx) => (idx === i ? { ...w, ...patch } : w)),
    );
  }
  function removeWindow(i: number) {
    setWindows((prev) => prev.filter((_, idx) => idx !== i));
  }
  function addWindow() {
    setWindows((prev) => [
      ...prev,
      { weekday: 1, startMinute: 540, endMinute: 1020 },
    ]);
  }

  // A window with end <= start can never produce a slot and the server rejects
  // it ('invalid_windows') — flag it inline and block Save so the agent isn't
  // bounced after a round-trip with a raw code (the old dead-end). Window index
  // → has-error.
  const invalidWindows = useMemo(
    () => windows.map((w) => w.endMinute <= w.startMinute),
    [windows],
  );
  const hasInvalidWindow = invalidWindows.some(Boolean);

  async function save() {
    // Belt-and-suspenders: the Save button is disabled while a window is
    // invalid, but guard here too so a programmatic call can't bypass it.
    if (hasInvalidWindow) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await saveAvailabilityAction({
        locale: props.locale,
        windows,
        settings,
      });
      if (res.ok) {
        setMsg({ tone: 'ok', text: labels.saved });
      } else {
        // Map the action's code to a localized message; never concatenate the
        // raw code (it leaked an English token to es-AR / pt-BR agents).
        setMsg({ tone: 'err', text: saveAvailabilityErrorLabel(res.error, labels) });
      }
    } catch {
      // A thrown server action (network / serialization error) would otherwise
      // leave the spinner stuck on "Saving…" with no feedback. Surface the
      // generic localized "couldn't save" label.
      setMsg({ tone: 'err', text: saveAvailabilityErrorLabel(undefined, labels) });
    } finally {
      // Always clear the saving state so the button never spins forever.
      setSaving(false);
    }
  }

  const setNum = (key: keyof Settings) => (value: number) =>
    setSettings((prev) => ({ ...prev, [key]: value }));

  return (
    <section className="max-w-3xl">
      <div>
        <h1 className="font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
          {labels.title}
        </h1>
        <p className="mt-3 max-w-[60ch] text-[14.5px] leading-relaxed text-neutral-400">
          {labels.description}
        </p>
        <TimezoneForm
          locale={props.locale}
          initialTimezone={props.timezone}
          timezones={props.timezones}
          labelTimestamp={props.timezoneLabelTimestamp}
          labels={{
            label: labels.timezoneNote, hint: labels.timezoneHint,
            save: labels.timezoneSave, saving: labels.timezoneSaving,
            saved: labels.timezoneSaved, invalid: labels.timezoneInvalid,
            unauthorized: labels.timezoneUnauthorized, error: labels.timezoneError,
            warning: labels.timezoneUnsetWarning ?? '',
            useDetected: labels.timezoneUseDetected ?? 'Use {tz}',
          }}
        />
      </div>

      <div className="mt-10 space-y-12">
        <Section label={labels.weeklyWindows}>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={settings.bookingsEnabledDefault}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  bookingsEnabledDefault: e.target.checked,
                }))
              }
              className="mt-1 h-4 w-4 shrink-0 rounded border-white/20 bg-white/[0.04] accent-sand-200"
            />
            <span>
              <span className="block text-[14.5px] text-neutral-100">
                {labels.bookingsEnabled}
              </span>
              <span className="mt-1 block text-[12.5px] leading-relaxed text-neutral-400">
                {labels.bookingsEnabledHint}
              </span>
            </span>
          </label>
          {!settings.bookingsEnabledDefault && (
            <p className="rounded-md border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-[12.5px] text-amber-200">
              {labels.bookingsDisabledWarning}
            </p>
          )}
          {windows.length === 0 && (
            <p className="text-[13.5px] text-neutral-400">
              {labels.emptyWindows}
            </p>
          )}
          <div className="space-y-3">
            {windows.map((w, i) => (
              <div
                key={i}
                className={
                  'rounded-md border bg-white/[0.015] px-3 py-3 ' +
                  (invalidWindows[i]
                    ? 'border-rose-400/40'
                    : 'border-white/[0.06]')
                }
              >
                {/* RESP (mobile audit #4): three w-32 controls (~411px) plus
                    the remove button overflowed the ~360px content column.
                    Stack them full-width below sm; restore the inline flow at
                    sm+. */}
                <div className="grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">
                <label className="block">
                  <span className={`block ${APP_EYEBROW} text-neutral-400`}>
                    {labels.day}
                  </span>
                  <span className="mt-1.5 block">
                    <Select
                      wrapperClassName="w-full sm:w-32"
                      value={String(w.weekday)}
                      onChange={(e) =>
                        updateWindow(i, { weekday: Number(e.target.value) })
                      }
                      className={selectCls}
                    >
                      {DAY_INDICES.map((idx) => (
                        <option key={idx} value={idx}>
                          {labels.days[idx]}
                        </option>
                      ))}
                    </Select>
                  </span>
                </label>
                <label className="block">
                  <span className={`block ${APP_EYEBROW} text-neutral-400`}>
                    {labels.from}
                  </span>
                  <span className="mt-1.5 block">
                    <input
                      type="time"
                      value={hhmm(w.startMinute)}
                      onChange={(e) =>
                        updateWindow(i, { startMinute: toMin(e.target.value) })
                      }
                      className={inputCls + ' w-full sm:w-32'}
                    />
                  </span>
                </label>
                <label className="block">
                  <span className={`block ${APP_EYEBROW} text-neutral-400`}>
                    {labels.to}
                  </span>
                  <span className="mt-1.5 block">
                    <input
                      type="time"
                      value={hhmm(w.endMinute)}
                      onChange={(e) =>
                        updateWindow(i, { endMinute: toMin(e.target.value) })
                      }
                      className={inputCls + ' w-full sm:w-32'}
                    />
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => removeWindow(i)}
                  className="rounded-full border border-white/10 px-3.5 py-2 text-[12.5px] text-neutral-300 transition hover:border-white/25 hover:bg-white/[0.04]"
                >
                  {labels.remove}
                </button>
                </div>
                {invalidWindows[i] && (
                  <p className="mt-2 text-[12.5px] text-rose-300">
                    {labels.windowEndBeforeStart}
                  </p>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addWindow}
            className="rounded-full border border-white/15 bg-white/[0.02] px-3.5 py-1.5 text-[12.5px] text-neutral-200 transition hover:border-white/25 hover:bg-white/[0.04]"
          >
            {labels.addWindow}
          </button>
        </Section>

        {/* Advanced booking rules — collapsed by default; the heading is the
            toggle. Defaults work for most agents, so this stays out of the way
            until someone wants to fine-tune slot length, buffers, notice, etc. */}
        <div className="grid grid-cols-1 gap-7 border-t border-white/[0.06] pt-8 md:grid-cols-[200px_1fr] md:gap-12">
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="flex min-h-9 items-center gap-2 font-mono text-[11px] uppercase tracking-[0.2em] text-sand-200 transition hover:text-sand-100"
            >
              <span
                aria-hidden="true"
                className={
                  'text-[10px] transition-transform ' +
                  (showAdvanced ? 'rotate-90' : '')
                }
              >
                ▸
              </span>
              {labels.bookingRules}
            </button>
            <p className="mt-2 text-[12px] leading-relaxed text-neutral-500">
              {labels.bookingRulesHint}
            </p>
          </div>
          {showAdvanced && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <NumberField
                label={labels.slotLength}
                hint={labels.slotLengthHint}
                value={settings.slotLengthMin}
                min={5}
                max={240}
                onChange={setNum('slotLengthMin')}
              />
              <NumberField
                label={labels.buffer}
                hint={labels.bufferHint}
                value={settings.bufferMin}
                min={0}
                max={240}
                onChange={setNum('bufferMin')}
              />
              <NumberField
                label={labels.minNotice}
                hint={labels.minNoticeHint}
                value={settings.minNoticeHours}
                min={0}
                max={168}
                onChange={setNum('minNoticeHours')}
              />
              <NumberField
                label={labels.horizon}
                hint={labels.horizonHint}
                value={settings.horizonDays}
                min={1}
                max={90}
                onChange={setNum('horizonDays')}
              />
              <NumberField
                label={labels.holdExpiry}
                hint={labels.holdExpiryHint}
                value={settings.holdExpiryHours}
                min={1}
                max={168}
                onChange={setNum('holdExpiryHours')}
              />
              <NumberField
                label={labels.reminderLead}
                hint={labels.reminderLeadHint}
                value={settings.reminderLeadMin}
                min={0}
                max={1440}
                onChange={setNum('reminderLeadMin')}
              />
            </div>
          )}
        </div>
      </div>


      {labels.calendarFeed && (
        <div className="mt-10 rounded-[16px] border border-white/[0.06] bg-white/[0.015] p-4" data-testid="calendar-feed">
          <div className={`${APP_EYEBROW} text-sand-200`}>
            {labels.calendarFeed}
          </div>
          <p className="mt-1 text-[13px] text-neutral-400">{labels.calendarFeedHint}</p>
          <CalendarFeedBlock
            locale={props.locale}
            initialUrl={props.calendarFeedUrl ?? null}
            generateLabel={labels.calendarFeedGenerate ?? 'Generate'}
            regenerateLabel={labels.calendarFeedRegenerate ?? 'Regenerate'}
            copiedLabel={labels.calendarFeedCopied ?? 'Copied'}
            copyLabel={labels.calendarFeedCopy ?? 'Copy'}
          />
        </div>
      )}

      {labels.dateOverrides && (
        <OverridesEditor
          locale={props.locale}
          timezone={props.timezone}
          initial={props.initialOverrides ?? []}
          holidayPresets={props.holidayPresets ?? []}
          labels={{
            dateOverrides: labels.dateOverrides,
            dateOverridesHint: labels.dateOverridesHint ?? '',
            addOverride: labels.addOverride ?? 'Add date',
            overrideWholeDay: labels.overrideWholeDay ?? 'Whole day',
            overrideLabel: labels.overrideLabel ?? 'Label',
            overrideDate: labels.overrideDate ?? 'Date',
            addHolidays: labels.addHolidays ?? 'Add holidays',
            holidaysUnavailable: labels.holidaysUnavailable ?? '',
            overrideRemove: labels.overrideRemove ?? 'Remove',
            overridesSaved: labels.overridesSaved ?? 'Saved',
            overridesSaveError: labels.overridesSaveError ?? labels.saveError,
            from: labels.from,
            to: labels.to,
            saveButton: labels.saveButton,
            saving: labels.saving,
          }}
        />
      )}

      {/* Sticky save bar — the form is long (windows + advanced knobs); keep the
          primary action reachable without scrolling to the bottom, and surface
          the saved/error status right beside the button where the eye is. */}
      {/* RESP (mobile audit #1, CRITICAL): the save bar pinned to bottom-0 sat
          UNDER the fixed mobile tab bar (z-30), so "Save availability" was
          covered and click-intercepted on a phone — availability could not be
          saved. Offset it above the tab bar below lg and raise it to z-40.
          Mirrors the inbox composer pattern. */}
      <div
        data-cookie-consent-avoid-bottom="true"
        className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-40 -mx-4 mt-2 flex items-center gap-4 border-t border-white/[0.08] bg-canvas/90 px-4 py-4 backdrop-blur-sm lg:bottom-0"
      >
        <button
          type="button"
          onClick={save}
          disabled={saving || hasInvalidWindow}
          className="rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-sand-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? labels.saving : labels.saveButton}
        </button>
        {msg && (
          <span
            role="status"
            className={
              'text-[13.5px] ' +
              (msg.tone === 'ok' ? 'text-emerald-300' : 'text-rose-300')
            }
          >
            {msg.text}
          </span>
        )}
      </div>
    </section>
  );
}


function CalendarFeedBlock(props: {
  locale: string;
  initialUrl: string | null;
  generateLabel: string;
  regenerateLabel: string;
  copiedLabel: string;
  copyLabel: string;
}) {
  const [url, setUrl] = useState(props.initialUrl);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  async function mint() {
    setBusy(true);
    try {
      const res = await generateCalendarFeedTokenAction(props.locale);
      if (res.ok) setUrl(res.url);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {url && (
        <input
          readOnly
          value={url}
          className="min-w-0 flex-1 rounded border border-white/15 bg-transparent px-2 py-1.5 text-[12.5px] text-neutral-200"
        />
      )}
      <button
        type="button"
        disabled={busy}
        onClick={mint}
        className="min-h-[36px] rounded-full border border-white/15 px-3 text-[12.5px] text-neutral-200 disabled:opacity-40"
      >
        {url ? props.regenerateLabel : props.generateLabel}
      </button>
      {url && (
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            } catch {
              /* ignore */
            }
          }}
          className="min-h-[36px] rounded-full border border-white/15 px-3 text-[12.5px] text-neutral-200"
        >
          {copied ? props.copiedLabel : props.copyLabel}
        </button>
      )}
    </div>
  );
}

function Section({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-7 border-t border-white/[0.06] pt-8 md:grid-cols-[200px_1fr] md:gap-12">
      <div>
        <div className={`${APP_EYEBROW} text-sand-200`}>
          {label}
        </div>
      </div>
      <div className="space-y-6">{children}</div>
    </div>
  );
}

function NumberField({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  // Local display text so the field doesn't fight the user mid-edit: clamping
  // on every keystroke (the old behaviour) snapped a cleared field straight to
  // `min` and bumped any below-min digit up, so you couldn't clear-and-retype
  // (e.g. 50 → 7 when min is 5). The draft renders raw text; clamping happens
  // on blur.
  const [draft, setDraft] = useState(String(value));

  const clamp = (text: string): number => {
    const raw = Number(text);
    const safe = Number.isFinite(raw) ? raw : min;
    return Math.min(max, Math.max(min, safe));
  };

  return (
    <label className="block">
      <span className={`block ${APP_EYEBROW} text-neutral-400`}>
        {label}
      </span>
      <span className="mt-1.5 block">
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={draft}
          onChange={(e) => {
            // Show what the user typed (incl. transient blank / out-of-range)…
            setDraft(e.target.value);
            // …but keep the committed value clamped into [min,max] at all times
            // so Save can never bounce on a server-rejected setting — even if
            // the user clicks Save without blurring first.
            onChange(clamp(e.target.value));
          }}
          onBlur={() => {
            // Normalise the visible value to the clamped result on blur, so a
            // below-min / blank entry settles to the floor the user will save.
            setDraft(String(clamp(draft)));
          }}
          className={inputCls}
        />
      </span>
      {hint && (
        <span className="mt-1.5 block text-[12px] leading-relaxed text-neutral-400">
          {hint}
        </span>
      )}
    </label>
  );
}
