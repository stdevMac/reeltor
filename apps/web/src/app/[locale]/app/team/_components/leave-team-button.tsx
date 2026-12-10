'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { leaveTeamAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

/**
 * Self-service leave for non-owner members, with a native <dialog> confirm
 * (focus trap + Esc-to-close for free, mirroring RemoveMemberDialog). On
 * success the leaver lands back in their personal workspace, so we route to
 * the dashboard instead of re-rendering a team page they no longer belong to.
 */
export function LeaveTeamButton() {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [pending, startTransition] = useTransition();
  // After an error, re-focus confirm once `pending` clears so focus stays inside
  // the open modal (disabled controls reject focus during the in-flight state).
  const [refocusConfirm, setRefocusConfirm] = useState(false);

  useEffect(() => {
    if (!pending && refocusConfirm) {
      // Never steal focus after the dialog was closed (cancel/Escape race).
      if (dialogRef.current?.open) {
        confirmRef.current?.focus();
      }
      setRefocusConfirm(false);
    }
  }, [pending, refocusConfirm]);

  function open() {
    // Reset-on-open parity with RemoveMemberDialog so a stale post-error
    // refocus flag cannot fire after a later open/close cycle.
    setRefocusConfirm(false);
    dialogRef.current?.showModal();
  }

  function restoreTriggerFocus() {
    // Explicit restore covers Escape/cancel/success paths when the host
    // environment does not restore focus for closed native dialogs.
    triggerRef.current?.focus();
  }

  function close() {
    // Clear before close so a pending error-path effect cannot refocus confirm
    // after the dialog is no longer open.
    setRefocusConfirm(false);
    dialogRef.current?.close();
  }

  function handleDialogClose() {
    setRefocusConfirm(false);
    restoreTriggerFocus();
  }

  function confirm() {
    startTransition(async () => {
      const res = await leaveTeamAction();
      if (res.ok) {
        close();
        // onClose restores trigger focus before we leave the Team page.
        router.push('/app');
        router.refresh();
      } else {
        // Keep the dialog open so the member can cancel or retry after reading
        // the toast. Schedule in-dialog focus restore for after pending.
        toast.error(teamErrorMessage(res.error, t));
        setRefocusConfirm(true);
      }
    });
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={open}
        className={`${APP_BTN_SECONDARY} text-neutral-400 hover:border-rose-400/40 hover:text-rose-200`}
      >
        {t('leave.cta')}
      </button>

      <dialog
        ref={dialogRef}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-surface p-6 text-neutral-100 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
        onClose={handleDialogClose}
        onCancel={(e) => {
          // Block Esc-close while the action is in flight.
          if (pending) e.preventDefault();
        }}
      >
        <h2
          id={titleId}
          className="font-display text-xl font-semibold leading-tight tracking-tight tabular-nums text-neutral-50"
        >
          {t('leave.title')}
        </h2>
        <p
          id={descriptionId}
          className="mt-3 text-sm leading-relaxed text-neutral-400"
        >
          {t('leave.body')}
        </p>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={close}
            disabled={pending}
            className={APP_BTN_SECONDARY}
          >
            {t('leave.cancel')}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={confirm}
            disabled={pending}
            className="inline-flex min-h-10 items-center justify-center rounded-lg bg-rose-500 px-4 py-2 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-40"
          >
            {pending ? t('leave.leaving') : t('leave.confirm')}
          </button>
        </div>
      </dialog>
    </>
  );
}
