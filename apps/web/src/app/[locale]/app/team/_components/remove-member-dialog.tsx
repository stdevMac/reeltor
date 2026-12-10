'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type RefObject,
} from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { useToast } from '@/components/toast';
import { removeMemberAction } from '../_actions';
import { teamErrorMessage } from '../_error-message';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface ReassignTarget {
  userId: string;
  name: string;
}

/**
 * Confirmation modal for removing a member. The manager first chooses whether
 * to reassign the member's Team work to another active member. The no-target
 * option is valid only when the member has no assigned Team work; the server
 * inventories and enforces that rule atomically. Rendered as a native <dialog>
 * so it gets focus-trapping and Esc-to-close for free.
 *
 * Success focus: after a successful remove the trigger often unmounts with the
 * member row. Pass `successFocusRef` (e.g. the members region or next stable
 * control) so focus lands somewhere durable. Without it we still best-effort
 * restore the trigger for cancel/Escape parity; wiring a roster-level target
 * is left for offboarding integration so Task 7 does not expand page/row APIs.
 */
export function RemoveMemberDialog({
  userId,
  name,
  reassignTargets,
  triggerLabel,
  successFocusRef,
}: {
  userId: string;
  name: string;
  reassignTargets: ReassignTarget[];
  triggerLabel: string;
  /** Optional stable focus target after successful remove (trigger may unmount). */
  successFocusRef?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations('team');
  const router = useRouter();
  const toast = useToast();
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const closedAfterSuccessRef = useRef(false);
  const [reassignTo, setReassignTo] = useState('');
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

  function restoreFocusAfterClose() {
    if (closedAfterSuccessRef.current) {
      closedAfterSuccessRef.current = false;
      const successTarget = successFocusRef?.current;
      // Prefer an explicit stable region/control when the remove trigger is
      // about to disappear with the member row.
      if (
        successTarget &&
        document.contains(successTarget) &&
        typeof successTarget.focus === 'function'
      ) {
        successTarget.focus();
        return;
      }
    }
    // Cancel/Escape (and success without a success target): restore trigger.
    triggerRef.current?.focus();
  }

  function open() {
    setReassignTo('');
    setRefocusConfirm(false);
    closedAfterSuccessRef.current = false;
    dialogRef.current?.showModal();
  }

  function close() {
    // Clear before close so a pending error-path effect cannot refocus confirm
    // after the dialog is no longer open.
    setRefocusConfirm(false);
    dialogRef.current?.close();
  }

  function handleDialogClose() {
    setRefocusConfirm(false);
    restoreFocusAfterClose();
  }

  function confirm() {
    startTransition(async () => {
      const res = await removeMemberAction({
        userId,
        reassignToUserId: reassignTo || undefined,
      });
      if (res.ok) {
        closedAfterSuccessRef.current = true;
        close();
        // onClose restores focus; refresh after so the roster updates.
        router.refresh();
      } else {
        // Keep the dialog open so the manager can pick a different reassignment
        // target or cancel. Schedule in-dialog focus restore for after pending.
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
        className="rounded-full border border-white/10 bg-white/[0.02] px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-rose-400/40 hover:text-rose-200"
      >
        {triggerLabel}
      </button>

      <dialog
        ref={dialogRef}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-neutral-900 p-6 text-neutral-100 backdrop:bg-black/60 backdrop:backdrop-blur-sm"
        onClose={handleDialogClose}
        onCancel={(e) => {
          // Block Esc-close while the action is in flight. Native trapping and
          // Escape semantics remain otherwise.
          if (pending) e.preventDefault();
        }}
      >
        <h2
          id={titleId}
          className="font-display text-[22px] font-semibold leading-tight tracking-tight text-neutral-50"
        >
          {t('remove.title', { name })}
        </h2>
        <p
          id={descriptionId}
          className="mt-3 text-[13.5px] leading-relaxed text-neutral-400"
        >
          {t('remove.body')}
        </p>

        <label className="mt-5 block">
          <span className={`block ${APP_EYEBROW} text-neutral-400`}>
            {t('remove.reassignLabel')}
          </span>
          <select
            value={reassignTo}
            onChange={(e) => setReassignTo(e.target.value)}
            disabled={pending}
            className="mt-1.5 w-full cursor-pointer rounded-lg border border-white/[0.08] bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 outline-none transition focus:border-sand-300/40 focus:ring-2 focus:ring-sand-300/30 disabled:opacity-50"
          >
            <option value="">{t('remove.reassignNone')}</option>
            {reassignTargets.map((target) => (
              <option key={target.userId} value={target.userId}>
                {target.name}
              </option>
            ))}
          </select>
        </label>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={close}
            disabled={pending}
            className="rounded-full border border-white/10 bg-white/[0.02] px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-200 transition hover:border-white/20 disabled:opacity-50"
          >
            {t('remove.cancel')}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={confirm}
            disabled={pending}
            className="rounded-full bg-rose-500 px-4 py-2 text-[13.5px] font-medium text-neutral-950 transition active:scale-[0.98] hover:bg-rose-400 disabled:opacity-50"
          >
            {pending ? t('members.saving') : t('remove.confirm')}
          </button>
        </div>
      </dialog>
    </>
  );
}
