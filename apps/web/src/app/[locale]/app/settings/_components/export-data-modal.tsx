'use client';

import { useEffect, useRef, useState } from 'react';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_EYEBROW,
} from '@/components/app-chrome';

// MISS-3 / BENCH-7 — Notion-style export modal. The previous "Download
// my data" was a bare <a download> that hammered the browser silently
// for agents with thousands of messages. Now the trigger opens a modal
// that:
//   - Explains what the file contains (matches the marketing FAQ).
//   - Lets the agent pick a format (JSON or CSV).
//   - Streams the download via fetch + Blob so the modal can show
//     "Preparing…" → "Ready" states instead of silently hanging.
//
// All copy comes in via props so the modal stays a pure client UI piece.

export interface ExportModalLabels {
  triggerCta: string;
  title: string;
  body: string;
  formatLabel: string;
  formatJson: string;
  formatCsv: string;
  download: string;
  preparing: string;
  cancel: string;
  errorLabel: string;
  /** Success confirmation after the browser download has been triggered. */
  downloaded: string;
  /** Dismiss button shown on the success screen. */
  close: string;
  /** Heads-up shown for the CSV format: it downloads two separate files. */
  csvTwoFilesNote: string;
}

// CSV exports two separate files (leads + conversations). Firing both
// downloads back-to-back makes some browsers drop the second one, so the
// second is deferred by this gap to let the first settle.
const SECOND_DOWNLOAD_DELAY_MS = 800;

// Kick off a browser download for an in-memory blob and clean up the object URL.
function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ExportDataModal({ labels }: { labels: ExportModalLabels }) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  // Confirmation state: a browser download is silent, so on slow links agents
  // re-clicked thinking nothing happened. Show an explicit "started" screen
  // instead of closing the modal out from under them.
  const [done, setDone] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const reset = (): void => {
    setBusy(false);
    setErr(false);
    setDone(false);
  };

  const onTrigger = (): void => {
    reset();
    setOpen(true);
  };

  useEffect(() => {
    if (!open || busy) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy]);

  // Move focus into the dialog on open (WCAG 2.4.3); restore to the trigger
  // on close. Mirrors MoreSheet focus management.
  useEffect(() => {
    if (!open) return undefined;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const focusables = (): HTMLElement[] =>
      panelRef.current
        ? Array.from(
            panelRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    // Defer one frame so radio inputs are mounted before we focus.
    const frame = requestAnimationFrame(() => {
      focusables()[0]?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  const onDownload = async (): Promise<void> => {
    if (busy) return;

    if (format === 'csv') {
      setBusy(true);
      setErr(false);
      try {
        const today = new Date().toISOString().slice(0, 10);
        // Fetch both blobs BEFORE triggering any download so a failure on the
        // second file doesn't leave the agent with a half-finished export.
        // A non-OK response previously fell through silently (no error, modal
        // closed) — surface it by throwing into the catch below.
        const leadsRes = await fetch('/api/me/export/leads.csv');
        if (!leadsRes.ok) throw new Error('leads export failed');
        const leadsBlob = await leadsRes.blob();
        const convRes = await fetch('/api/me/export/conversations.csv');
        if (!convRes.ok) throw new Error('conversations export failed');
        const convBlob = await convRes.blob();

        triggerDownload(leadsBlob, `reeltor-leads-${today}.csv`);
        // Defer the second download — back-to-back programmatic clicks make
        // some browsers silently drop the second file. The note in the modal
        // tells the agent to expect two files so neither looks "missing".
        setTimeout(() => {
          triggerDownload(convBlob, `reeltor-conversations-${today}.csv`);
        }, SECOND_DOWNLOAD_DELAY_MS);
        setDone(true);
      } catch {
        setErr(true);
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setErr(false);
    try {
      const res = await fetch('/api/me/export');
      if (!res.ok) {
        setErr(true);
        setBusy(false);
        return;
      }
      triggerDownload(await res.blob(), 'reeltor-export.json');
      setDone(true);
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={onTrigger}
        data-testid="export-data-trigger"
        className={APP_BTN_SECONDARY}
      >
        {labels.triggerCta}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-data-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setOpen(false);
          }}
        >
          <div
            ref={panelRef}
            className="w-full max-w-[440px] rounded-2xl border border-white/[0.08] bg-surface p-6 shadow-2xl"
          >
            <h3
              id="export-data-modal-title"
              className="font-display text-xl font-semibold tracking-tight tabular-nums text-neutral-50"
            >
              {labels.title}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-400">
              {done ? labels.downloaded : labels.body}
            </p>

            {done ? (
              <div className="mt-6 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className={APP_BTN_PRIMARY}
                >
                  {labels.close}
                </button>
              </div>
            ) : (
            <>
            <fieldset className="mt-5">
              <legend className={`${APP_EYEBROW} text-neutral-400`}>
                {labels.formatLabel}
              </legend>
              <div className="mt-2 flex flex-col gap-2">
                <label
                  className={
                    'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm transition-colors duration-150 ease-out ' +
                    (format === 'json'
                      ? 'border-sand-300/40 bg-sand-300/[0.06] text-sand-100'
                      : 'border-white/[0.08] bg-surface-elevated text-neutral-200 hover:border-white/[0.16]')
                  }
                >
                  <input
                    type="radio"
                    name="export-format"
                    value="json"
                    checked={format === 'json'}
                    onChange={() => setFormat('json')}
                    className="accent-sand-300"
                  />
                  {labels.formatJson}
                </label>
                <label
                  className={
                    'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm transition-colors duration-150 ease-out ' +
                    (format === 'csv'
                      ? 'border-sand-300/40 bg-sand-300/[0.06] text-sand-100'
                      : 'border-white/[0.08] bg-surface-elevated text-neutral-200 hover:border-white/[0.16]')
                  }
                >
                  <input
                    type="radio"
                    name="export-format"
                    value="csv"
                    checked={format === 'csv'}
                    onChange={() => setFormat('csv')}
                    className="accent-sand-300"
                  />
                  {labels.formatCsv}
                </label>
              </div>
              {format === 'csv' && (
                <p className="mt-2 text-xs leading-relaxed text-neutral-400">
                  {labels.csvTwoFilesNote}
                </p>
              )}
            </fieldset>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={busy}
                className={APP_BTN_SECONDARY}
              >
                {labels.cancel}
              </button>
              <button
                type="button"
                onClick={onDownload}
                disabled={busy}
                className={APP_BTN_PRIMARY}
              >
                {busy ? labels.preparing : labels.download}
              </button>
            </div>

            {err && (
              <p
                role="alert"
                className="mt-3 text-xs leading-relaxed text-rose-300"
              >
                {labels.errorLabel}
              </p>
            )}
            </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
