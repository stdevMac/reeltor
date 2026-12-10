'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmButton } from '@/components/confirm-button';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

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
        className={`${APP_BTN_SECONDARY} text-neutral-400 hover:text-neutral-200`}
        confirmingClassName="flex flex-wrap items-center gap-2"
      />
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}
