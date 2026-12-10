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
      className="inline-flex min-h-8 items-center text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 rounded disabled:opacity-40"
      confirmingClassName="flex flex-wrap items-center gap-2"
    />
  );
}
