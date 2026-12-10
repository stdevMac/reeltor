'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmButton } from '@/components/confirm-button';

export function DisconnectButton({
  label,
  confirmMessage,
  confirmLabel,
  cancelLabel,
  errorMessage,
}: {
  label: string;
  confirmMessage: string;
  confirmLabel: string;
  cancelLabel: string;
  errorMessage: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setError(null);
    const res = await fetch('/api/whatsapp/disconnect', { method: 'POST' });
    if (!res.ok) {
      setError(errorMessage);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <ConfirmButton
        labels={{
          trigger: label,
          confirmMessage,
          confirm: confirmLabel,
          cancel: cancelLabel,
        }}
        onConfirm={disconnect}
        className="rounded-full border border-white/10 px-5 py-2.5 text-[14px] font-medium text-neutral-400 transition hover:border-white/20 hover:text-neutral-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
        confirmingClassName="flex flex-wrap items-center gap-2"
      />
      {error && (
        <p role="alert" className="text-[12px] text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
