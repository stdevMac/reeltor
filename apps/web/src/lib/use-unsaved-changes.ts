'use client';

import { useEffect, useState } from 'react';

/**
 * Form-level dirty tracking with the browser's leave-page prompt. Wire
 * `markDirty` to the form's `onChange` and `markClean` to `onSubmit` so a
 * normal save never triggers the prompt, only a reload/close mid-edit does.
 */
export function useUnsavedChanges() {
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return {
    dirty,
    markDirty: () => setDirty(true),
    markClean: () => setDirty(false),
  };
}
