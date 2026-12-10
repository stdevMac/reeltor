import type { InterviewStep } from '@/components/onboarding/interview-steps';

/**
 * The interview error codes that own a dedicated message, mapped to the flat
 * `interview` catalog key that carries it. Any code outside this map — one the
 * server adds or renames later, or a raw message that leaked through — resolves
 * to the generic message, so a new code can never surface a missing-translation
 * crash to the user. next-intl renders the raw key path when a message is
 * missing, so an unmapped code must never reach the translator: `page.tsx`
 * resolves these keys statically and hands the strings down as labels.
 *
 * `generic` is deliberately absent: it IS the fallback.
 */
export const INTERVIEW_ERROR_LABEL_KEYS = {
  invalid_display_name: 'errorInvalidName',
  invalid_city: 'errorInvalidCity',
  invalid_phone: 'errorInvalidPhone',
  invalid_listing_url: 'errorInvalidListing',
  slug_taken: 'errorSlugTaken',
  viewer_read_only: 'errorViewerReadOnly',
  unauthorized: 'errorUnauthorized',
  same_number: 'errorSameNumber',
} as const satisfies Record<string, string>;

export type InterviewErrorLabelCode = keyof typeof INTERVIEW_ERROR_LABEL_KEYS;

export const KNOWN_CODES = new Set(
  Object.keys(INTERVIEW_ERROR_LABEL_KEYS) as InterviewErrorLabelCode[],
);

/**
 * The step that owns each field-level code. This is the half that turns a dead
 * end into a correction: the interview submits from the phone step, so without
 * routing the agent reads "that city is invalid" while looking at a phone box
 * and cannot tell which of six answers to fix. Authority and slug codes own no
 * field, so they leave the agent where they are.
 */
const CODE_STEP: Partial<Record<string, InterviewStep>> = {
  invalid_display_name: 'name',
  invalid_listing_url: 'listing',
  invalid_city: 'where',
  invalid_phone: 'phone',
  same_number: 'phone',
};

/**
 * Resolve an interview error code to its message. `labels` is the pre-resolved
 * `interview` catalog the server component passes to the client form; unknown
 * codes and absent keys both fall back to the generic message.
 */
export function interviewErrorMessage(
  code: string | undefined,
  labels: Record<string, string>,
): string {
  const key =
    code && KNOWN_CODES.has(code as InterviewErrorLabelCode)
      ? INTERVIEW_ERROR_LABEL_KEYS[code as InterviewErrorLabelCode]
      : undefined;
  return (key ? labels[key] : undefined) ?? labels.error ?? '';
}

/** The step that owns the field this code names, or null when none does. */
export function interviewErrorStep(code: string | undefined): InterviewStep | null {
  return (code ? CODE_STEP[code] : undefined) ?? null;
}
