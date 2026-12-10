'use client';

import { useEffect, useRef, useState } from 'react';
import { Pencil, Check } from '@phosphor-icons/react';
import { Select } from '@/components/select';
import { APP_EYEBROW } from '@/components/app-chrome';

type FieldKind = 'number' | 'text' | 'select';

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
  numberMin?: number;
  numberMax?: number;
  placeholder?: string;
  action: (formData: FormData) => Promise<void>;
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
  numberMin,
  numberMax,
  placeholder,
  action,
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setEditing(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      submit(e.currentTarget.value);
    }
  };

  return (
    <div className="grid grid-cols-[104px_1fr_auto] items-baseline gap-3 border-b border-white/[0.04] py-3 last:border-b-0 sm:grid-cols-[140px_1fr_auto]">
      <dt className={`${APP_EYEBROW} text-neutral-400`}>
        {label}
      </dt>
      <dd className="text-[14px] text-neutral-100">
        {!editing ? (
          <button
            type="button"
            onClick={() => {
              setError(false);
              setEditing(true);
            }}
            className="-mx-1 -my-1.5 inline-flex min-h-8 items-center rounded px-1 text-left transition hover:bg-white/[0.03]"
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
            className="rounded-md border border-white/15 bg-white/[0.04] py-1 pl-2.5 pr-8 text-[13.5px] text-neutral-100 outline-none focus:border-sand-300/60"
          >
            <option value="">—</option>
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
            inputMode={kind === 'number' ? 'numeric' : undefined}
            min={numberMin}
            max={numberMax}
            step={kind === 'number' ? '1' : undefined}
            defaultValue={rawValue}
            disabled={pending}
            placeholder={placeholder}
            onBlur={(e) => submit(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            className="w-full rounded-md border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[13.5px] text-neutral-100 outline-none focus:border-sand-300/60"
          />
        )}
      </dd>
      <div className="flex items-center gap-1.5">
        {pending && (
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-400">
            {labels.saving}
          </span>
        )}
        {justSaved && !pending && (
          <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.16em] text-sand-200">
            <Check size={11} weight="bold" aria-hidden="true" />
            {labels.saved}
          </span>
        )}
        {error && !pending && !justSaved && (
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-rose-300">
            {labels.saveError}
          </span>
        )}
        {!editing && !pending && !justSaved && !error && (
          <button
            type="button"
            onClick={() => {
              setError(false);
              setEditing(true);
            }}
            aria-label={labels.editAria}
            className="-my-2 -mr-2 grid h-9 w-9 place-items-center rounded-full text-neutral-500 transition hover:bg-white/[0.04] hover:text-neutral-200"
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
