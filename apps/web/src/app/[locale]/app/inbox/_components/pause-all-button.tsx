'use client';

import { ConfirmButton } from '@/components/confirm-button';

/**
 * Bulk pause/resume toggle for the inbox header. Thin wrapper over the
 * shared ConfirmButton (E11): same two-step confirm, shared 8s
 * auto-cancel, count-aware confirm message. Keeps the exact prop
 * surface inbox/page.tsx already uses so the page needs no changes.
 */
export function PauseAllButton({
  action,
  allPaused,
  count,
  labels,
  className,
}: {
  action: () => Promise<void>;
  allPaused: boolean;
  count: number;
  labels: {
    pauseAll: string;
    resumeAll: string;
    pauseAllHint: string;
    resumeAllHint: string;
    pauseAllConfirm: string;
    resumeAllConfirm: string;
    confirm: string;
    cancel: string;
  };
  className: string;
}) {
  const message = (
    allPaused ? labels.resumeAllConfirm : labels.pauseAllConfirm
  ).replace('__COUNT__', String(count));
  return (
    <ConfirmButton
      onConfirm={action}
      className={className}
      title={allPaused ? labels.resumeAllHint : labels.pauseAllHint}
      testId="pause-all-toggle"
      labels={{
        trigger: allPaused ? labels.resumeAll : labels.pauseAll,
        confirmMessage: message,
        confirm: labels.confirm,
        cancel: labels.cancel,
      }}
    />
  );
}
