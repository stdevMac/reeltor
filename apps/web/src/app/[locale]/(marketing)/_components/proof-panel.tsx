'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

type ErrorKey =
  | 'invalid_url'
  | 'unsupported'
  | 'failed'
  | 'ip_daily_cap'
  | 'global_daily_cap'
  | 'turn_cap'
  | 'not_ready'
  | 'not_found'
  | 'invalid_request'
  | 'rate_limited';

const KNOWN_ERRORS = new Set<ErrorKey>([
  'invalid_url',
  'unsupported',
  'failed',
  'ip_daily_cap',
  'global_daily_cap',
  'turn_cap',
  'not_ready',
  'not_found',
  'invalid_request',
  'rate_limited',
]);

/** API error codes do not map 1:1 onto copy keys; unknown codes must never
 *  leak a raw `marketing.proof.errors.*` key into the UI. */
function errorKeyFor(code: unknown): ErrorKey {
  if (code === 'unsupported_source') return 'unsupported';
  return typeof code === 'string' && KNOWN_ERRORS.has(code as ErrorKey)
    ? (code as ErrorKey)
    : 'failed';
}

type SessionState = {
  sessionToken: string;
  status: string;
  maxTurns: number;
  turnsUsed?: number;
  title?: string | null;
};

/**
 * Pre-paywall proof surface: paste a listing URL, wait for the snapshot, chat
 * with a grounded assistant, convert when the free turns run out.
 */
export function ProofPanel({ locale }: { locale: string }) {
  const t = useTranslations('marketing.proof');
  const [url, setUrl] = useState('');
  const [session, setSession] = useState<SessionState | null>(null);
  const [message, setMessage] = useState('');
  const [log, setLog] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pollStatus = useCallback(async (token: string) => {
    const res = await fetch(`/api/proof/session?token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    return (await res.json()) as {
      status: string;
      turnsUsed: number;
      maxTurns: number;
      listingSnapshot?: { title?: string };
    };
  }, []);

  useEffect(() => {
    if (!session || session.status !== 'pending') return;
    const id = setInterval(async () => {
      const next = await pollStatus(session.sessionToken);
      if (!next) return;
      if (next.status !== 'pending') {
        setSession((s) =>
          s
            ? {
                ...s,
                status: next.status,
                turnsUsed: next.turnsUsed,
                maxTurns: next.maxTurns,
                title: next.listingSnapshot?.title ?? null,
              }
            : s,
        );
      }
    }, 2000);
    return () => clearInterval(id);
  }, [session, pollStatus]);

  async function start() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/proof/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url, locale }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(t(`errors.${errorKeyFor(data.error)}`));
        return;
      }
      setSession({
        sessionToken: data.sessionToken,
        status: data.status,
        maxTurns: data.maxTurns,
        turnsUsed: 0,
      });
      setLog([]);
    } catch {
      setError(t('errors.failed'));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!session || !message.trim()) return;
    setError(null);
    setBusy(true);
    const userMsg = message.trim();
    setMessage('');
    setLog((prev) => [...prev, { role: 'user', text: userMsg }]);
    try {
      const res = await fetch('/api/proof/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionToken: session.sessionToken, message: userMsg }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(t(`errors.${errorKeyFor(data.error)}`));
        return;
      }
      setLog((prev) => [...prev, { role: 'assistant', text: data.reply }]);
      setSession((s) =>
        s
          ? { ...s, turnsUsed: data.turnsUsed, maxTurns: data.maxTurns }
          : s,
      );
    } catch {
      setError(t('errors.failed'));
    } finally {
      setBusy(false);
    }
  }

  const turnsLeft =
    session && session.maxTurns != null
      ? Math.max(0, session.maxTurns - (session.turnsUsed ?? 0))
      : null;
  const exhausted = turnsLeft === 0 && session?.status === 'ready';

  return (
    <div className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-7 md:p-10">
      <h1 className="font-display text-[26px] font-semibold tracking-tight text-neutral-50 md:text-[30px]">
        {t('title')}
      </h1>
      <p className="mt-2 max-w-[60ch] text-[14px] text-neutral-400">{t('subtitle')}</p>

      {!session ? (
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <label className="flex-1 text-[13px] text-neutral-300">
            {t('urlLabel')}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('urlPlaceholder')}
              className="mt-1 w-full rounded-lg border border-white/10 bg-canvas px-3 py-2 text-neutral-100"
            />
          </label>
          <button
            type="button"
            disabled={busy || !url.trim()}
            onClick={() => void start()}
            className="mt-auto inline-flex items-center justify-center rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950 disabled:opacity-50"
          >
            {t('startCta')}
          </button>
        </div>
      ) : null}

      {session?.status === 'pending' ? (
        <p className="mt-6 text-[14px] text-sand-200">{t('importing')}</p>
      ) : null}
      {session?.status === 'unsupported' ? (
        <p className="mt-6 text-[14px] text-rose-200">{t('errors.unsupported')}</p>
      ) : null}
      {session?.status === 'failed' ? (
        <p className="mt-6 text-[14px] text-rose-200">{t('errors.failed')}</p>
      ) : null}

      {session?.status === 'ready' ? (
        <div className="mt-6">
          {session.title ? (
            <p className="text-[14px] font-medium text-neutral-100">{session.title}</p>
          ) : null}
          <p className="mt-1 text-[13px] text-neutral-400">{t('ready')}</p>
          {turnsLeft != null ? (
            <p className="mt-1 text-[12px] text-neutral-400">
              {t('turnsLeft', { left: turnsLeft })}
            </p>
          ) : null}

          <div className="mt-4 max-h-64 space-y-2 overflow-y-auto rounded-xl border border-white/[0.06] bg-canvas p-4">
            {log.map((m, i) => (
              <p
                key={i}
                className={
                  m.role === 'user'
                    ? 'text-[13.5px] text-neutral-200'
                    : 'text-[13.5px] text-sand-100'
                }
              >
                {m.text}
              </p>
            ))}
          </div>

          {!exhausted ? (
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="flex-1 rounded-lg border border-white/10 bg-canvas px-3 py-2 text-[13.5px] text-neutral-100"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void send();
                }}
              />
              <button
                type="button"
                disabled={busy || !message.trim()}
                onClick={() => void send()}
                className="rounded-full border border-white/15 px-4 py-2 text-[13px] text-neutral-100 disabled:opacity-50"
              >
                →
              </button>
            </div>
          ) : (
            <div className="mt-6 rounded-2xl border border-sand-300/30 bg-sand-300/[0.08] p-5">
              <p className="font-medium text-sand-50">{t('conversionTitle')}</p>
              <p className="mt-1 text-[13.5px] text-sand-100/80">{t('conversionBody')}</p>
              <Link
                href={`/${locale}/sign-up`}
                className="mt-4 inline-flex rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950"
              >
                {t('conversionCta')}
              </Link>
            </div>
          )}
        </div>
      ) : null}

      {error ? <p className="mt-4 text-[13px] text-rose-200">{error}</p> : null}
    </div>
  );
}
