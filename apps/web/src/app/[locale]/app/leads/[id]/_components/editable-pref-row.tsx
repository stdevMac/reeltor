'use client';

import { useEffect, useRef, useState } from 'react';
import { Pencil, Check } from '@phosphor-icons/react';
import { Select } from '@/components/select';
import { APP_EYEBROW, APP_INPUT } from '@/components/app-chrome';

type FieldKind = 'number' | 'amount' | 'text' | 'select';

interface Option {
  value: string;
  label: string;
}

interface Props {
  label: string;
  display: string; // value shown when not editing (formatted; "—" for empty)
  rawValue: string; // string used to seed the input
  kind: FieldKind;
  options?: Option[]; // when kind === 'select'
  /** A select without the empty choice. */
  required?: boolean;
  numberMin?: number;
  numberMax?: number;
  /** Smallest step of a number: 0.5 for baths. */
  numberStep?: number;
  placeholder?: string;
  action: (formData: FormData) => Promise<void>;
  /** Show the value without edit controls (e.g. a teammate's lead). */
  readOnly?: boolean;
  labels: {
    editAria: string; // ARIA for the pencil button (formatted with field name)
    saving: string;
    saved: string;
    saveError: string;
  };
}

// Inline-editable preference row used on the lead detail page. Read-only
// by default; pencil swaps in an input/select; blur / Enter / select
// change submits via a hidden form bound to the server action. Esc
// discards. Optimistic "Saved" pill appears for ~1.2s after success.
export function EditablePrefRow({
  label,
  display,
  rawValue,
  kind,
  options,
  required = false,
  numberMin,
  numberMax,
  numberStep = 1,
  placeholder,
  action,
  readOnly = false,
  labels,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      if (inputRef.current instanceof HTMLInputElement) {
        inputRef.current.select();
      }
    }
  }, [editing]);

  const submit = async (value: string) => {
    if (value === rawValue) {
      setEditing(false);
      return;
    }
    const fd = new FormData();
    fd.set('value', value);
    setPending(true);
    setError(false);
    try {
      await action(fd);
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1200);
    } catch {
      // The server action threw (network, validation, unauthorized). Surface
      // it instead of silently closing the row with the change discarded.
      setError(true);
    } finally {
      setPending(false);
      setEditing(false);
    }
  };

  const submitInput = (input: HTMLInputElement) => {
    // What a number field cannot read comes back empty, and empty erases.
    if (input.validity.badInput) {
      setError(true);
      setEditing(false);
      return;
    }
    submit(input.value);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setEditing(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submitInput(e.currentTarget);
    }
  };

  return (
    <div className="grid grid-cols-[104px_1fr_auto] items-baseline gap-3 border-b border-white/[0.06] py-3 last:border-b-0 sm:grid-cols-[140px_1fr_auto]">
      <dt className={`${APP_EYEBROW} text-neutral-400`}>
        {label}
      </dt>
      <dd className="text-sm tabular-nums text-neutral-100">
        {readOnly ? (
          display || <span className="text-neutral-500">—</span>
        ) : !editing ? (
          <button
            type="button"
            onClick={() => {
              setError(false);
              setEditing(true);
            }}
            className="-mx-1 -my-1.5 inline-flex min-h-8 items-center rounded-md px-1 text-left transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            {display || (
              <span className="text-neutral-500">{placeholder ?? '—'}</span>
            )}
          </button>
        ) : kind === 'select' ? (
          <Select
            wrapperClassName="w-full"
            iconClassName="right-2.5 h-3 w-3"
            ref={inputRef as React.RefObject<HTMLSelectElement>}
            aria-label={label}
            defaultValue={rawValue}
            disabled={pending}
            onBlur={(e) => submit(e.currentTarget.value)}
            onChange={(e) => submit(e.currentTarget.value)}
            className="rounded-lg border border-white/[0.08] bg-surface-elevated py-1 pl-2.5 pr-8 text-sm text-neutral-100 outline-none transition-colors duration-150 ease-out focus:border-sand-300/60 focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            {!required && <option value="">—</option>}
            {options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : (
          <input
            ref={inputRef as React.RefObject<HTMLInputElement>}
            type={kind === 'number' ? 'number' : 'text'}
            aria-label={label}
            inputMode={kind === 'amount' || (kind === 'number' && numberStep >= 1) ? 'numeric' : kind === 'number' ? 'decimal' : undefined}
            min={numberMin}
            max={numberMax}
            step={kind === 'number' ? numberStep : undefined}
            defaultValue={rawValue}
            disabled={pending}
            placeholder={placeholder}
            onBlur={(e) => submitInput(e.currentTarget)}
            onKeyDown={onKeyDown}
            className={`${APP_INPUT} py-1 tabular-nums`}
          />
        )}
      </dd>
      <div className="flex items-center gap-1.5">
        {pending && (
          <span className="text-xs font-medium text-neutral-400">
            {labels.saving}
          </span>
        )}
        {justSaved && !pending && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-sand-200">
            <Check size={11} weight="bold" aria-hidden="true" />
            {labels.saved}
          </span>
        )}
        {error && !pending && !justSaved && (
          <span className="text-xs font-medium text-rose-300">
            {labels.saveError}
          </span>
        )}
        {!readOnly && !editing && !pending && !justSaved && !error && (
          <button
            type="button"
            onClick={() => {
              setError(false);
              setEditing(true);
            }}
            aria-label={labels.editAria}
            className="-my-2 -mr-2 grid h-9 w-9 place-items-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
