'use client';

import { useCallback, useState } from 'react';
import { X } from '@phosphor-icons/react';
import {
  AMENITY_KEYS,
  amenityKey,
  type AmenityKey,
} from '@reeltor/i18n/amenities';
import { APP_INPUT } from '@/components/app-chrome';

interface AmenitiesInputProps {
  initial?: string[];
  presetLabels: Record<AmenityKey, string>;
  addCustomLabel: string;
}

export function AmenitiesInput({
  initial,
  presetLabels,
  addCustomLabel,
}: AmenitiesInputProps) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initial ?? []),
  );
  const [customInput, setCustomInput] = useState('');

  const toggle = useCallback((amenity: AmenityKey) => {
    setSelected((prev) => {
      const others = [...prev].filter((a) => amenityKey(a) !== amenity);
      return new Set(others.length < prev.size ? others : [...prev, amenity]);
    });
  }, []);

  // The agent's own word ("Alberca") lights up the button and stays stored.
  const has = useCallback(
    (key: AmenityKey) => [...selected].some((a) => amenityKey(a) === key),
    [selected],
  );

  const typed = customInput.trim().toLowerCase();
  const known = amenityKey(typed);
  const isNew = typed !== '' && !selected.has(typed) && !(known && has(known));

  const addCustom = useCallback(() => {
    if (isNew) setSelected((prev) => new Set(prev).add(typed));
    setCustomInput('');
  }, [isNew, typed]);

  const removeCustom = useCallback((amenity: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(amenity);
      return next;
    });
  }, []);

  const allAmenities = Array.from(selected);
  const customAmenities = allAmenities.filter((a) => !amenityKey(a));

  return (
    <div>
      {/* A word typed and left in the box counts. It gets no chip on blur: that
          would move Save away from under the pointer and lose the click. */}
      <input
        type="hidden"
        name="amenities"
        value={JSON.stringify(isNew ? [...allAmenities, typed] : allAmenities)}
      />

      <div className="flex flex-wrap gap-2">
        {AMENITY_KEYS.map((amenity) => (
          <button
            key={amenity}
            type="button"
            aria-pressed={has(amenity)}
            onClick={() => toggle(amenity)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${
              has(amenity)
                ? 'border-sand-300/60 bg-sand-200/10 text-sand-200'
                : 'border-white/[0.08] bg-surface-elevated text-neutral-400 hover:border-white/[0.16] hover:text-neutral-200'
            }`}
          >
            {presetLabels[amenity]}
          </button>
        ))}
      </div>

      {customAmenities.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {customAmenities.map((amenity) => (
            <span
              key={amenity}
              className="inline-flex items-center gap-1.5 rounded-md border border-sand-300/60 bg-sand-200/10 px-2.5 py-1 text-xs font-medium text-sand-200"
            >
              {amenity}
              <button
                type="button"
                aria-label={amenity}
                onClick={() => removeCustom(amenity)}
                className="inline-flex items-center text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
              >
                <X size={12} weight="bold" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="mt-3">
        <input
          type="text"
          value={customInput}
          onChange={(e) => setCustomInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCustom();
            }
          }}
          placeholder={addCustomLabel}
          aria-label={addCustomLabel}
          className={`${APP_INPUT} max-w-60`}
        />
      </div>
    </div>
  );
}
