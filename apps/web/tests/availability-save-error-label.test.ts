/**
 * Unit test for the availability editor's error-code -> label mapping.
 *
 * The save action returns 'unauthorized' | 'invalid_windows' |
 * 'invalid_settings' (or, on an unexpected failure, something else). The
 * editor previously concatenated the raw code onto the error label, leaking an
 * untranslated English token to es-AR / pt-BR agents. This pins each branch +
 * the generic fallback.
 */
import { describe, expect, it } from 'vitest';

import {
  saveAvailabilityErrorLabel,
  type SaveErrorLabels,
} from '../src/app/[locale]/app/availability/_save-error';

const labels: SaveErrorLabels = {
  saveError: 'generic',
  saveErrorUnauthorized: 'unauthorized',
  saveErrorInvalidWindows: 'invalid-windows',
  saveErrorInvalidSettings: 'invalid-settings',
};

describe('saveAvailabilityErrorLabel', () => {
  it('maps unauthorized to the unauthorized label', () => {
    expect(saveAvailabilityErrorLabel('unauthorized', labels)).toBe(
      'unauthorized',
    );
  });

  it('maps invalid_windows to the invalid-windows label', () => {
    expect(saveAvailabilityErrorLabel('invalid_windows', labels)).toBe(
      'invalid-windows',
    );
  });

  it('maps invalid_settings to the invalid-settings label', () => {
    expect(saveAvailabilityErrorLabel('invalid_settings', labels)).toBe(
      'invalid-settings',
    );
  });

  it('falls back to the generic label for unknown / empty / undefined codes', () => {
    expect(saveAvailabilityErrorLabel('boom', labels)).toBe('generic');
    expect(saveAvailabilityErrorLabel('', labels)).toBe('generic');
    expect(saveAvailabilityErrorLabel(undefined, labels)).toBe('generic');
  });
});
