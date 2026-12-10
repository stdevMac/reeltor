'use client';

import { useEffect, useState, useTransition } from 'react';
import { Select } from '@/components/select';
import { useToast } from '@/components/toast';

type LeadState = 'soft' | 'qualified';

interface Props {
  initial: LeadState;
  action: (formData: FormData) => Promise<void>;
  labels: {
    soft: string;
    qualified: string;
    aria: string;
    error: string;
  };
}

// Client wrapper for the lead-state <select> (E3). Runs the bound server
// action in a transition with an optimistic value: the select flips
// immediately, disables while the write runs (Select ships
// disabled:opacity-50), and rolls back with an error toast if the action
// rejects.
export function StateChanger({ initial, action, labels }: Props) {
  const [value, setValue] = useState<LeadState>(initial);
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  // Reconcile with a changed server `initial` after refresh/navigation when
  // no optimistic write is in flight (Q9).
  useEffect(() => {
    if (!isPending) {
      setValue(initial);
    }
  }, [initial, isPending]);

  function handleChange(next: LeadState) {
    if (next === value) return;
    const previous = value;
    setValue(next);
    startTransition(async () => {
      try {
        const formData = new FormData();
        formData.set('state', next);
        await action(formData);
      } catch {
        setValue(previous);
        toast.error(labels.error);
      }
    });
  }

  return (
    <span className="inline-flex">
      <Select
        iconClassName="right-2.5 h-3 w-3"
        name="state"
        value={value}
        disabled={isPending}
        aria-busy={isPending}
        aria-label={labels.aria}
        onChange={(e) => handleChange(e.currentTarget.value as LeadState)}
        className="rounded-full border border-white/15 bg-white/[0.03] py-1 pl-3 pr-8 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-100 outline-none transition hover:border-white/25 focus:border-sand-300/60"
      >
        <option value="soft">{labels.soft}</option>
        <option value="qualified">{labels.qualified}</option>
      </Select>
    </span>
  );
}
