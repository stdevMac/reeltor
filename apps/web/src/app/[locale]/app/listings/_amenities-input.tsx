'use client';

import { useCallback, useState } from 'react';
import { X } from '@phosphor-icons/react';
import { APP_INPUT } from '@/components/app-chrome';

const PRESET_AMENITIES = [
  'pool', 'gym', 'balcony', 'elevator', 'laundry', 'security',
  'storage', 'rooftop', 'garden', 'ac', 'heating', 'furnished',
] as const;

interface AmenitiesInputProps {
  initial?: string[];
  presetLabels: Record<(typeof PRESET_AMENITIES)[number], string>;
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

  const toggle = useCallback((amenity: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(amenity)) next.delete(amenity);
      else next.add(amenity);
      return next;
    });
  }, []);

  const addCustom = useCallback(() => {
    const trimmed = customInput.trim().toLowerCase();
    if (trimmed && !selected.has(trimmed)) {
      setSelected((prev) => new Set(prev).add(trimmed));
      setCustomInput('');
    }
  }, [customInput, selected]);

  const removeCustom = useCallback((amenity: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(amenity);
      return next;
    });
  }, []);

  const allAmenities = Array.from(selected);
  const customAmenities = allAmenities.filter(
    (a) => !(PRESET_AMENITIES as readonly string[]).includes(a),
  );

  return (
    <div>
      <input type="hidden" name="amenities" value={JSON.stringify(allAmenities)} />

      <div className="flex flex-wrap gap-2">
        {PRESET_AMENITIES.map((amenity) => (
          <button
            key={amenity}
            type="button"
            aria-pressed={selected.has(amenity)}
            onClick={() => toggle(amenity)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${
              selected.has(amenity)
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
