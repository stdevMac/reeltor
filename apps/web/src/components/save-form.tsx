'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useSaveForm, type Refusal, type SaveAction } from '@/lib/use-save-form';

/** Says why a save was refused, where the reader is taken after pressing Save. */
export function SaveRefused({
  refusal,
  messages,
  fields = {},
}: {
  refusal: Refusal | null;
  /** By error code; `generic` for any other. */
  messages: Record<string, string>;
  fields?: Record<string, string>;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!refusal) return;
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView?.({ block: 'center' });
  }, [refusal]);
  if (!refusal) return null;
  const field = fields[refusal.errorField ?? ''];
  return (
    <div
      ref={box}
      role="alert"
      tabIndex={-1}
      className="mb-8 rounded-2xl border surface-error px-4 py-3 text-sm leading-relaxed focus:outline-none"
    >
      {messages[refusal.error] ?? (field && messages.invalid_input) ?? messages.generic}
      {field && ` (${field})`}
    </div>
  );
}

/** `useSaveForm` for server-component pages. */
export function SaveForm({
  action,
  messages,
  className,
  children,
}: {
  action: SaveAction;
  messages: Record<string, string>;
  className?: string;
  children: ReactNode;
}) {
  const { refusal, formProps } = useSaveForm(action);
  return (
    <form {...formProps} className={className}>
      <SaveRefused refusal={refusal} messages={messages} />
      {children}
    </form>
  );
}
