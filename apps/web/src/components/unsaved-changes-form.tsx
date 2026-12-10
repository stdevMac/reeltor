'use client';

import type { ComponentProps } from 'react';
import { useUnsavedChanges } from '@/lib/use-unsaved-changes';

/**
 * Drop-in `<form>` for server-component pages that want the leave-page
 * prompt without becoming client components themselves. Server actions are
 * serialisable, so `action` passes straight through.
 */
export function UnsavedChangesForm({
  children,
  onChange,
  onSubmit,
  ...rest
}: ComponentProps<'form'>) {
  const { dirty, markDirty, markClean } = useUnsavedChanges();
  return (
    <form
      {...rest}
      data-dirty={dirty || undefined}
      onChange={(e) => {
        markDirty();
        onChange?.(e);
      }}
      onSubmit={(e) => {
        markClean();
        onSubmit?.(e);
      }}
    >
      {children}
    </form>
  );
}
