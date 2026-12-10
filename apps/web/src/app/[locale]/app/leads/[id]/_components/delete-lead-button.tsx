'use client';

import { Trash } from '@phosphor-icons/react';
import { ConfirmButton } from '@/components/confirm-button';

interface Props {
  action: () => Promise<void>;
  labels: {
    trigger: string;
    confirm: string;
    confirmAction: string;
    cancel: string;
  };
}

export function DeleteLeadButton({ action, labels }: Props) {
  return (
    <ConfirmButton
      labels={{
        trigger: labels.trigger,
        confirmMessage: labels.confirm,
        confirm: labels.confirmAction,
        cancel: labels.cancel,
      }}
      onConfirm={action}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-400/[0.06] px-3 py-1.5 text-xs font-medium text-rose-200 transition-colors duration-150 ease-out hover:bg-rose-400/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/40"
      confirmingClassName="flex flex-wrap items-center justify-end gap-2"
      confirmButtonClassName="min-h-8 rounded-lg bg-rose-500 px-3 py-1 text-xs font-medium text-white transition-colors duration-150 ease-out hover:bg-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/40 disabled:opacity-40"
    >
      <Trash size={13} aria-hidden="true" />
      <span>{labels.trigger}</span>
    </ConfirmButton>
  );
}
