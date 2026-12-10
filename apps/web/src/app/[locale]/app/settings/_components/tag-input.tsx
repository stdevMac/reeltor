'use client';

import { useCallback, useId, useState } from 'react';

interface TagInputProps {
  /** Hidden form field name; submits a JSON array of strings. */
  name: string;
  initial?: string[];
  placeholder: string;
  addLabel: string;
  removeLabel: string;
  /** Accessible label for the text entry (e.g. "Areas you serve"). */
  ariaLabel: string;
}

/**
 * Generic free-tag chip input. Type a value and press Enter (or comma) to
 * add a chip; click ✕ to remove. The current set is submitted as a JSON
 * array in a hidden field, mirroring the listing amenities input — but with
 * no presets, since the values (e.g. neighborhoods) are agent-specific.
 */
export function TagInput({
  name,
  initial,
  placeholder,
  addLabel,
  removeLabel,
  ariaLabel,
}: TagInputProps) {
  const [tags, setTags] = useState<string[]>(() => dedupe(initial ?? []));
  const [draft, setDraft] = useState('');
  const inputId = useId();

  const add = useCallback(() => {
    // A pasted list ("Palermo, Recoleta, Belgrano") should become one chip
    // per entry, not a single comma-laden chip. Split on commas and newlines,
    // then dedupe case-insensitively against existing tags and within the batch.
    const pieces = draft
      .split(/[,\n]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (pieces.length === 0) return;
    setTags((prev) => {
      const next = [...prev];
      for (const piece of pieces) {
        if (!next.some((t) => t.toLowerCase() === piece.toLowerCase())) {
          next.push(piece);
        }
      }
      return next;
    });
    setDraft('');
  }, [draft]);

  const remove = useCallback((tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  }, []);

  return (
    <div>
      <input type="hidden" name={name} value={JSON.stringify(tags)} />

      {tags.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {tags.map((tag) => (
            <li
              key={tag}
              className="inline-flex items-center gap-1.5 rounded-full border border-sand-300/60 bg-sand-200/10 px-3 py-1 text-[12.5px] text-sand-200"
            >
              {tag}
              <button
                type="button"
                onClick={() => remove(tag)}
                aria-label={`${removeLabel}: ${tag}`}
                className="rounded text-[11px] leading-none text-neutral-400 outline-none transition hover:text-neutral-100 focus-visible:ring-2 focus-visible:ring-sand-300/40"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2">
        <input
          id={inputId}
          type="text"
          value={draft}
          aria-label={ariaLabel}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder}
          className="w-full max-w-[280px] rounded-md border border-white/10 bg-white/[0.02] px-3 py-1.5 text-[13px] text-neutral-100 outline-none transition placeholder:text-neutral-500 focus:border-sand-300/60 focus-visible:ring-2 focus-visible:ring-sand-300/40"
        />
        <button
          type="button"
          onClick={add}
          className="shrink-0 rounded-full border border-white/10 px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-300 outline-none transition hover:border-sand-300/50 hover:text-sand-100 focus-visible:ring-2 focus-visible:ring-sand-300/40"
        >
          {addLabel}
        </button>
      </div>
    </div>
  );
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}
