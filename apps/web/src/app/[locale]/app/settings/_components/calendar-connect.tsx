'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
} from '@/components/app-chrome';

export function CalendarConnect(props: {
  configured: boolean;
  connection: {
    accountEmail: string | null;
    readBusyEnabled: boolean;
    writeEventsEnabled: boolean;
    lastSyncError: string | null;
  } | null;
  banner: 'connected' | 'error' | null;
}) {
  const t = useTranslations('settings');
  const [conn, setConn] = useState(props.connection);
  const [busy, setBusy] = useState(false);
  const [patchError, setPatchError] = useState(false);

  if (!props.configured) return null;

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    setPatchError(false);
    try {
      const res = await fetch('/api/calendar/google', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setPatchError(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (data.connection === null) {
        setConn(null);
      } else if (data.connection) {
        setConn(data.connection);
      }
    } catch {
      setPatchError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      data-testid="calendar-connect"
      className={APP_CARD}
    >
      <h2 className="font-display text-xl font-semibold text-neutral-50">
        {t('calendarTitle')}
      </h2>
      {props.banner === 'connected' && (
        <p className="mt-2 text-sm text-emerald-300">{t('calendarConnectedBanner')}</p>
      )}
      {(props.banner === 'error' || patchError) && (
        <p role="alert" className="mt-2 text-sm text-rose-300">
          {t('calendarErrorBanner')}
        </p>
      )}

      {!conn ? (
        <button
          type="button"
          data-testid="calendar-connect-start"
          onClick={() => {
            // Full document navigation: the start route Set-Cookies and 302s
            // to Google. next/link soft-nav would not run that OAuth handshake.
            window.location.assign('/api/calendar/google/start');
          }}
          className={`mt-4 ${APP_BTN_PRIMARY}`}
        >
          {t('calendarConnect')}
        </button>
      ) : (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-neutral-300">
            {t('calendarConnected', { email: conn.accountEmail ?? 'Google' })}
          </p>
          <label className="flex items-center gap-2 text-sm text-neutral-200">
            <input
              type="checkbox"
              checked={conn.readBusyEnabled}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setConn({ ...conn, readBusyEnabled: next });
                void patch({ readBusyEnabled: next });
              }}
            />
            {t('calendarReadBusy')}
          </label>
          <label className="flex items-center gap-2 text-sm text-neutral-200">
            <input
              type="checkbox"
              checked={conn.writeEventsEnabled}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setConn({ ...conn, writeEventsEnabled: next });
                void patch({ writeEventsEnabled: next });
              }}
            />
            {t('calendarWriteEvents')}
          </label>
          {conn.lastSyncError && (
            <p className="text-xs text-rose-300">
              {t('calendarSyncError', { error: conn.lastSyncError })}
            </p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void patch({ disconnect: true })}
            className={`${APP_BTN_SECONDARY} min-h-9 px-3 py-1.5 text-xs`}
          >
            {t('calendarDisconnect')}
          </button>
        </div>
      )}
    </section>
  );
}
