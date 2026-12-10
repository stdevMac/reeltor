'use client';

import { useFormStatus } from 'react-dom';
import type { ReactNode } from 'react';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';

/**
 * Submit button that reflects the parent `<form action={...}>`'s pending
 * state via `useFormStatus()`. Disables itself and swaps to `pendingLabel`
 * while the server action runs, so double-submits are blocked and the user
 * gets feedback instead of a frozen-looking button.
 *
 * Must be rendered as a descendant of the `<form>` it belongs to (a
 * `useFormStatus` requirement).
 */
export function SubmitButton({
  children,
  pendingLabel,
  className,
}: {
  children: ReactNode;
  pendingLabel: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className={className ?? APP_BTN_PRIMARY}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
