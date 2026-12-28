'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';

/** Why the server did not save. */
export interface Refusal {
  error: string;
  errorField?: string;
}

/** Redirects when it saved, and returns the reason when it did not. */
export type SaveAction = (formData: FormData) => Promise<Refusal | void>;

/**
 * A form that keeps what was typed when the server refuses it, and asks before
 * the page is left with unsaved changes.
 *
 * A refused save must not redirect: Next builds the page, and the form with it,
 * anew after a redirect. React empties a form when its action ends, so that is
 * stopped here as well. Spread `formProps` on the form.
 */
export function useSaveForm(save: SaveAction) {
  const [refusal, submit] = useActionState(
    async (_: Refusal | null, formData: FormData): Promise<Refusal | null> => {
      try {
        return (await save(formData)) ?? null;
      } catch (err) {
        unstable_rethrow(err);
        // The connection dropped. The error page would throw away the form.
        return { error: 'generic' };
      }
    },
    null,
  );
  const [dirty, setDirty] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // A native listener: React does not deliver its own events while it commits.
  useEffect(() => {
    const el = form.current;
    if (!el) return;
    const keep = (e: Event) => {
      if (e.target === el) e.preventDefault();
    };
    el.addEventListener('reset', keep);
    return () => el.removeEventListener('reset', keep);
  }, []);

  useEffect(() => {
    if (refusal) setDirty(true);
  }, [refusal]);

  return {
    refusal,
    formProps: {
      ref: form,
      action: submit,
      'data-dirty': dirty || undefined,
      onChange: () => setDirty(true),
      onSubmit: () => setDirty(false),
    },
  };
}
