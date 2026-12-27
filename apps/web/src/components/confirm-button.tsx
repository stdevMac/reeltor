'use client';

import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/toast';

/**
 * Two-step confirm control — matches the inline confirm pattern used by
 * PauseAllButton so destructive actions don't fall back to window.confirm().
 * Failures surface via toast (errorLabel or common.actionFailed) and
 * isPending holds the trigger disabled until onConfirm settles.
 */
export function ConfirmButton({
  onConfirm,
  disabled,
  labels,
  errorLabel,
  className,
  confirmingClassName,
  confirmButtonClassName,
  cancelButtonClassName,
  children,
  title,
  ariaLabel,
  testId,
}: {
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  /** Optional tooltip forwarded to the trigger button. */
  title?: string;
  /** Optional accessible name when the visible trigger is too terse. */
  ariaLabel?: string;
  /** Optional data-testid forwarded to the trigger button. */
  testId?: string;
  /** Override the toast shown when onConfirm rejects. */
  errorLabel?: string;
  labels: {
    trigger: string;
    confirmMessage: string;
    confirm: string;
    cancel: string;
  };
  className?: string;
  confirmingClassName?: string;
  confirmButtonClassName?: string;
  cancelButtonClassName?: string;
  children?: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const [isPending, startTransition] = useTransition();
  const toast = useToast();
  const tCommon = useTranslations('common');

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 8000);
    return () => clearTimeout(timer);
  }, [confirming]);

  function handleConfirm() {
    setConfirming(false);
    startTransition(async () => {
      try {
        await onConfirm();
      } catch (err) {
        // A server action that redirects rejects by design; that is success.
        if (isRedirectError(err)) throw err;
        toast.error(errorLabel ?? tCommon('actionFailed'));
      }
    });
  }

  if (confirming) {
    return (
      <div
        className={
          confirmingClassName ??
          'flex flex-wrap items-center gap-2'
        }
      >
        <span className="text-xs text-neutral-300">
          {labels.confirmMessage}
        </span>
        <button
          type="button"
          onClick={handleConfirm}
          disabled={isPending}
          className={
            confirmButtonClassName ??
            'rounded-lg bg-sand-200 px-3 py-1.5 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 disabled:opacity-40'
          }
        >
          {labels.confirm}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className={
            cancelButtonClassName ??
            'rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-neutral-100'
          }
        >
          {labels.cancel}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      disabled={disabled || isPending}
      title={title}
      aria-label={ariaLabel}
      data-testid={testId}
      className={className}
    >
      {children ?? labels.trigger}
    </button>
  );
}
