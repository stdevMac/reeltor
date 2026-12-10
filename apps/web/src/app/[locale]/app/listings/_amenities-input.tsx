'use client';

import { useCallback, useState } from 'react';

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
            onClick={() => toggle(amenity)}
            className={`rounded-full border px-3 py-1 text-[12.5px] transition ${
              selected.has(amenity)
                ? 'border-sand-300/60 bg-sand-200/10 text-sand-200'
                : 'border-white/10 text-neutral-400 hover:border-white/20 hover:text-neutral-200'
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
              className="inline-flex items-center gap-1.5 rounded-full border border-sand-300/60 bg-sand-200/10 px-3 py-1 text-[12.5px] text-sand-200"
            >
              {amenity}
              <button
                type="button"
                onClick={() => removeCustom(amenity)}
                className="text-[10px] text-neutral-400 hover:text-neutral-200"
              >
                ✕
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
          className="w-full max-w-[240px] rounded-md border border-white/10 bg-white/[0.02] px-3 py-1.5 text-[13px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60"
        />
      </div>
    </div>
  );
}
