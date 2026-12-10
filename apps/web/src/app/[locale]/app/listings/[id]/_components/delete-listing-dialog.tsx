'use client';

import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { useRef, useState } from 'react';
import { APP_BTN_SECONDARY, APP_INPUT } from '@/components/app-chrome';

interface DeleteListingDialogProps {
  listingTitle: string;
  deleteAction: () => Promise<void>;
  labels: {
    trigger: string;
    title: string;
    body: string;
    confirm: string;
    cancel: string;
    error: string;
  };
}

export function DeleteListingDialog({
  listingTitle,
  deleteAction,
  labels,
}: DeleteListingDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(false);

  const isMatch =
    confirmText.trim().toLowerCase() === listingTitle.trim().toLowerCase();

  function open() {
    setConfirmText('');
    setError(false);
    setDeleting(false);
    dialogRef.current?.showModal();
  }

  function close() {
    dialogRef.current?.close();
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-rose-400/30 bg-rose-400/[0.06] px-4 py-2 text-sm font-medium text-rose-300 transition-colors duration-150 ease-out hover:bg-rose-400/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      >
        {labels.trigger}
      </button>

      <dialog
        ref={dialogRef}
        className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-surface p-0 text-neutral-100 shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      >
        <div className="p-6">
          <h3 className="font-display text-lg font-semibold tracking-tight text-neutral-50">
            {labels.title}
          </h3>
          <p className="mt-3 text-sm leading-relaxed text-neutral-400">
            {labels.body}
          </p>
          <input
            type="text"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={listingTitle}
            className={`${APP_INPUT} mt-4 focus:border-rose-400/40 focus-visible:ring-rose-400/40`}
          />
          <div className="mt-5 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={close}
              className={APP_BTN_SECONDARY}
            >
              {labels.cancel}
            </button>
            <button
              type="button"
              disabled={!isMatch || deleting}
              onClick={async () => {
                setDeleting(true);
                setError(false);
                try {
                  await deleteAction();
                } catch (err) {
                  // A successful delete redirects via the Server Action, which
                  // throws Next's redirect sentinel — re-throw it so navigation
                  // still happens. Any other error is a real failure: reset the
                  // busy flag and surface inline feedback instead of leaving the
                  // button stuck on the '...' label forever.
                  if (isRedirectError(err)) throw err;
                  setError(true);
                  setDeleting(false);
                }
              }}
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-rose-500 px-4 py-2 text-sm font-medium text-white transition-colors duration-150 ease-out hover:bg-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              {deleting ? '...' : labels.confirm}
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 text-sm text-rose-300">
              {labels.error}
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}
