'use client';

import { ConfirmButton } from '@/components/confirm-button';

/**
 * D3: One-tap clear of the seeded demo thread with an inline confirm step.
 */
export function ClearDemoButton({
  action,
  label,
  confirmLabel,
  confirmActionLabel,
  cancelLabel,
}: {
  action: () => Promise<void>;
  label: string;
  confirmLabel: string;
  confirmActionLabel: string;
  cancelLabel: string;
}) {
  return (
    <ConfirmButton
      labels={{
        trigger: label,
        confirmMessage: confirmLabel,
        confirm: confirmActionLabel,
        cancel: cancelLabel,
      }}
      onConfirm={action}
      className="inline-flex min-h-8 items-center font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-500 transition hover:text-neutral-300 disabled:opacity-40"
      confirmingClassName="flex flex-wrap items-center gap-2"
    />
  );
}
