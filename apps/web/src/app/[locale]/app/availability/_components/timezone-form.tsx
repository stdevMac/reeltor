'use client';

import { useEffect, useRef, useState } from 'react';
import { Select, selectCls } from '@/components/select';
import { closestTimezone } from '@/lib/closest-timezone';
import { tzLabel } from '@/lib/tz-label';
import { saveTimezoneAction } from '../_actions';
import { APP_BTN_SECONDARY, APP_EYEBROW } from '@/components/app-chrome';

type Labels = {
  label: string; hint: string; save: string; saving: string; saved: string;
  invalid: string; unauthorized: string; error: string; warning: string;
  /** Template with a `{tz}` placeholder for the detected-zone shortcut. */
  useDetected: string;
};

export function TimezoneForm(props: {
  locale: string;
  initialTimezone: string;
  timezones: readonly string[];
  labelTimestamp: number;
  labels: Labels;
}) {
  const [timezone, setTimezone] = useState(props.initialTimezone);
  const [savedTimezone, setSavedTimezone] = useState(props.initialTimezone);
  const [status, setStatus] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<
    'invalid_timezone' | 'unauthorized' | 'viewer_read_only' | 'save_failed' | null
  >(null);
  const pendingRef = useRef(false);
  const requestIdRef = useRef(0);
  const initialTimezoneRef = useRef(props.initialTimezone);
  // Browser-reported zone, offered as a one-tap fix while the profile still
  // sits on the UTC default. Only surfaced when it is a zone we accept.
  const [detected, setDetected] = useState<string | null>(null);
  useEffect(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const match = tz && closestTimezone(tz, props.timezones);
      if (match && match !== 'UTC') setDetected(match);
    } catch {
      // Older engines without resolvedOptions().timeZone — keep the manual path.
    }
  }, [props.timezones]);

  useEffect(() => {
    if (initialTimezoneRef.current === props.initialTimezone) return;
    initialTimezoneRef.current = props.initialTimezone;
    requestIdRef.current += 1;
    pendingRef.current = false;
    setTimezone(props.initialTimezone);
    setSavedTimezone(props.initialTimezone);
    setStatus('idle');
    setError(null);
  }, [props.initialTimezone]);

  async function save(override?: string) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    const requestId = ++requestIdRef.current;
    const submittedTimezone = override ?? timezone;
    if (override) setTimezone(override);
    setStatus('pending');
    setError(null);
    try {
      const result = await saveTimezoneAction(props.locale, submittedTimezone);
      if (requestId !== requestIdRef.current) return;
      if (result.ok) {
        setSavedTimezone(submittedTimezone);
        setStatus('saved');
      } else {
        setError(result.error);
        setStatus('error');
      }
    } catch {
      if (requestId !== requestIdRef.current) return;
      setError('save_failed');
      setStatus('error');
    } finally {
      if (requestId === requestIdRef.current) pendingRef.current = false;
    }
  }

  const errorText = error === 'invalid_timezone' ? props.labels.invalid
    : error === 'unauthorized' ? props.labels.unauthorized : props.labels.error;
  const labelDate = new Date(props.labelTimestamp);

  return (
    <div className="mt-5 max-w-md">
      <label htmlFor="availability-timezone" className={`block ${APP_EYEBROW} text-neutral-400`}>
        {props.labels.label}
      </label>
      <p className="mt-1 text-xs leading-relaxed text-neutral-400">{props.labels.hint}</p>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select id="availability-timezone" value={timezone} disabled={status === 'pending'} onChange={(e) => { if (pendingRef.current) return; setTimezone(e.target.value); setStatus('idle'); }} wrapperClassName="w-full sm:flex-1" className={selectCls + ' min-h-11'}>
          {props.timezones.map((tz) => <option key={tz} value={tz}>{tzLabel(tz, labelDate)}</option>)}
        </Select>
        <button type="button" onClick={() => save()} disabled={status === 'pending'} className={`${APP_BTN_SECONDARY} min-h-11 border-sand-300/40 bg-sand-300/[0.08] text-sand-100 hover:bg-sand-300/[0.14] disabled:cursor-wait`}>
          {status === 'pending' ? props.labels.saving : props.labels.save}
        </button>
      </div>
      <div aria-live="polite" className="mt-2 min-h-5 text-xs">
        {status === 'saved' && <span className="text-emerald-300">{props.labels.saved}</span>}
        {status === 'error' && <span className="text-rose-300">{errorText}</span>}
      </div>
      {savedTimezone === 'UTC' && (
        <div className="mt-1 rounded-lg border border-amber-400/25 bg-amber-900/15 px-3 py-2 text-sm text-amber-200">
          <p>{props.labels.warning}</p>
          {detected && (
            <button
              type="button"
              onClick={() => save(detected)}
              disabled={status === 'pending'}
              data-testid="use-detected-timezone"
              className="mt-2 inline-flex min-h-9 items-center rounded-lg border border-amber-300/40 bg-amber-300/10 px-3.5 text-xs font-medium text-amber-100 transition-colors duration-150 ease-out hover:bg-amber-300/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 disabled:cursor-wait disabled:opacity-70"
            >
              {props.labels.useDetected.replace('{tz}', tzLabel(detected, labelDate) ?? detected)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
