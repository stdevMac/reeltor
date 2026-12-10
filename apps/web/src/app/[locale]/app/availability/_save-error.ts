/**
 * Pure mapping from a saveAvailabilityAction error code to the localized label
 * the editor should display.
 *
 * The server action (./_actions.ts) can return:
 *   unauthorized     -> not signed in
 *   invalid_windows  -> a weekly window failed validation (e.g. end <= start)
 *   invalid_settings -> a booking-rule value is out of range
 *   anything else    -> generic "couldn't save" fallback
 *
 * Before this existed the editor concatenated the raw code onto the error
 * label ("Couldn't save invalid_windows"), surfacing an untranslated English
 * token to es-AR / pt-BR agents. Extracted out of the React component so the
 * branch coverage can be unit tested without JSDOM, mirroring _first-touch-error.ts.
 */

/** The subset of the editor's labels this mapping reads. */
export interface SaveErrorLabels {
  saveError: string;
  saveErrorUnauthorized: string;
  saveErrorInvalidWindows: string;
  saveErrorInvalidSettings: string;
}

export function saveAvailabilityErrorLabel(
  code: string | undefined,
  labels: SaveErrorLabels,
): string {
  switch (code) {
    case 'unauthorized':
      return labels.saveErrorUnauthorized;
    case 'invalid_windows':
      return labels.saveErrorInvalidWindows;
    case 'invalid_settings':
      return labels.saveErrorInvalidSettings;
    default:
      return labels.saveError;
  }
}
