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
      className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/30 bg-rose-400/[0.04] px-3 py-1.5 text-[12.5px] text-rose-200 transition hover:bg-rose-400/[0.10]"
      confirmingClassName="flex flex-wrap items-center justify-end gap-2"
      confirmButtonClassName="rounded-full bg-rose-500 px-3 py-1 text-[12px] font-medium text-white transition hover:bg-rose-400 disabled:opacity-40"
    >
      <Trash size={13} aria-hidden="true" />
      <span>{labels.trigger}</span>
    </ConfirmButton>
  );
}
