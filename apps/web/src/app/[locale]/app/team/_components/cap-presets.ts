/**
 * Per-member monthly usage cap presets for the manager roster.
 *
 *   Starter   = { video: 2, message: 800,  touchup: 25 }
 *   Standard  = { video: 8, message: 3000, touchup: 80 }
 *   Unlimited = no caps (all null)
 */
export interface PresetCaps {
  video: number | null;
  message: number | null;
  touchup: number | null;
}

export type PresetKey = 'starter' | 'standard' | 'unlimited' | 'custom';

/** The three concrete presets, in display order. `custom` is implicit only. */
export const CAP_PRESETS: Record<
  Exclude<PresetKey, 'custom'>,
  PresetCaps
> = {
  starter: {
    video: 2,
    message: 800,
    touchup: 25,
  },
  standard: {
    video: 8,
    message: 3000,
    touchup: 80,
  },
  unlimited: { video: null, message: null, touchup: null },
};

/** Order the preset options render in the select (excluding the implicit custom). */
export const PRESET_ORDER: Array<Exclude<PresetKey, 'custom'>> = [
  'starter',
  'standard',
  'unlimited',
];

/**
 * Resolve which preset (if any) a set of caps corresponds to. Returns the
 * matching preset key when all three values line up exactly, otherwise
 * 'custom'. All-null always maps to 'unlimited'.
 */
export function presetForCaps(caps: PresetCaps): PresetKey {
  for (const key of PRESET_ORDER) {
    const preset = CAP_PRESETS[key];
    if (
      preset.video === caps.video &&
      preset.message === caps.message &&
      preset.touchup === caps.touchup
    ) {
      return key;
    }
  }
  return 'custom';
}
