'use client';

import { useState, useEffect } from 'react';
import {
  APP_BTN_SECONDARY,
  APP_EYEBROW,
  APP_INPUT,
} from '@/components/app-chrome';

// Track 04 — Danger Zone (account deletion).
//
// Red-tinted card at the bottom of /app/settings. Clicking "Delete
// account" opens a modal that requires the user to type the exact phrase
//   DELETE <their email>
// before the destructive button enables. On success the API returns a
// locale-correct redirect path; a 409 says what has to happen first.

type Labels = {
  sectionLabel: string;
  title: string;
  description: string;
  openButton: string;
  modalTitle: string;
  modalBody: string;
  confirmHint: string;
  confirmPlaceholder: string;
  cancel: string;
  confirmButton: string;
  deleting: string;
  errorBusy: string;
  errorOwnsTeam: string;
  errorLastAdmin: string;
  errorGeneric: string;
};

export function DangerZone({
  email,
  locale,
  labels,
}: {
  email: string;
  locale: string;
  labels: Labels;
}) {
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const expected = `DELETE ${email}`;
  const matches = confirmText === expected;

  // Reset modal state every time it closes so a re-open starts clean.
  useEffect(() => {
    if (!open) {
      setConfirmText('');
      setErr(null);
      setSubmitting(false);
    }
  }, [open]);

  async function handleDelete() {
    setErr(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/me/delete', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: expected, locale }),
      });
      if (res.status === 200) {
        const json = (await res.json().catch(() => ({}))) as {
          redirect?: string;
        };
        // Hard-replace so the back button doesn't return to a now-404
        // settings page. window.location is intentional over next/router
        // because the row is gone and any RSC fetch would 401.
        window.location.replace(json.redirect ?? `/${locale}`);
        return;
      }
      if (res.status === 409) {
        const { error } = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setErr(
          error === 'owns_team_with_members'
            ? labels.errorOwnsTeam
            : error === 'last_admin'
              ? labels.errorLastAdmin
              : labels.errorBusy,
        );
      } else {
        setErr(labels.errorGeneric);
      }
    } catch {
      setErr(labels.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-12">
      <div className="grid grid-cols-1 gap-7 border-t border-white/[0.06] pt-8 md:grid-cols-[200px_1fr] md:gap-12">
        <div>
          <div className={`${APP_EYEBROW} text-rose-300/80`}>
            {labels.sectionLabel}
          </div>
        </div>
        <div className="space-y-4">
          <div className="rounded-xl border surface-error px-4 py-4">
            <div className="text-sm font-medium text-rose-100">
              {labels.title}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-rose-200/80">
              {labels.description}
            </p>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="mt-4 inline-flex min-h-10 items-center justify-center rounded-lg border border-rose-400/40 bg-rose-500/[0.08] px-4 py-2 text-sm font-medium text-rose-100 transition-colors duration-150 ease-out hover:border-rose-400/60 hover:bg-rose-500/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              {labels.openButton}
            </button>
          </div>
        </div>
      </div>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="danger-zone-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-surface p-6 shadow-2xl">
            <h2
              id="danger-zone-title"
              className="font-display text-xl font-semibold leading-tight tabular-nums text-rose-100"
            >
              {labels.modalTitle}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-neutral-300">
              {labels.modalBody}
            </p>
            <p className="mt-4 text-xs leading-relaxed text-neutral-400">
              {/* H3: server already interpolated {phrase} via next-intl t().
                  No client-side replace, no FORMATTING_ERROR. */}
              {labels.confirmHint}
            </p>
            <input
              type="text"
              autoFocus
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={labels.confirmPlaceholder}
              className={`mt-2 ${APP_INPUT} font-mono focus:border-rose-400/60 focus-visible:ring-rose-400/40`}
              aria-label={labels.confirmHint}
            />

            {err && (
              <div className="mt-4 rounded-lg border surface-error px-3 py-2 text-xs">
                {err}
              </div>
            )}

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={submitting}
                className={APP_BTN_SECONDARY}
              >
                {labels.cancel}
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={!matches || submitting}
                className="inline-flex min-h-10 items-center justify-center rounded-lg bg-rose-500 px-4 py-2 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:bg-rose-500/30 disabled:text-rose-100/40"
              >
                {submitting ? labels.deleting : labels.confirmButton}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
