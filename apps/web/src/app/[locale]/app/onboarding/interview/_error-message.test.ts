import { describe, expect, it } from 'vitest';
import {
  INTERVIEW_ERROR_LABEL_KEYS,
  KNOWN_CODES,
  interviewErrorMessage,
  interviewErrorStep,
} from './_error-message';

const labels: Record<string, string> = {
  error: 'Something went wrong. Please try again.',
  errorInvalidName: 'That name is too short.',
  errorInvalidCity: 'Tell us where you work.',
  errorInvalidPhone: 'That WhatsApp number does not look right.',
  errorInvalidListing: 'That listing link does not look right.',
  errorSlugTaken: 'That public address is taken.',
  errorViewerReadOnly: 'Your team access is read only.',
  errorUnauthorized: 'Your session expired.',
  errorSameNumber: 'That personal number matches your work WhatsApp.',
};

describe('interviewErrorMessage', () => {
  it('resolves every known code to its own message', () => {
    for (const code of KNOWN_CODES) {
      const message = interviewErrorMessage(code, labels);
      expect(message, code).toBe(labels[INTERVIEW_ERROR_LABEL_KEYS[code]]);
      expect(message, code).not.toBe(labels.error);
    }
  });

  it('falls back to the generic message for an unmapped or missing code', () => {
    expect(interviewErrorMessage('generic', labels)).toBe(labels.error);
    expect(interviewErrorMessage('a_code_the_server_added_later', labels)).toBe(labels.error);
    expect(interviewErrorMessage(undefined, labels)).toBe(labels.error);
  });

  it('falls back rather than throwing when the label catalog is missing the key', () => {
    expect(interviewErrorMessage('slug_taken', { error: labels.error! })).toBe(labels.error);
  });
});

describe('interviewErrorStep', () => {
  it('routes each field code back to the step that owns the field', () => {
    expect(interviewErrorStep('invalid_display_name')).toBe('name');
    expect(interviewErrorStep('invalid_listing_url')).toBe('listing');
    expect(interviewErrorStep('invalid_city')).toBe('where');
    expect(interviewErrorStep('invalid_phone')).toBe('phone');
    expect(interviewErrorStep('same_number')).toBe('phone');
  });

  it('leaves the agent where they are for codes that own no field', () => {
    for (const code of ['slug_taken', 'viewer_read_only', 'unauthorized', 'generic', 'nonsense']) {
      expect(interviewErrorStep(code), code).toBeNull();
    }
    expect(interviewErrorStep(undefined)).toBeNull();
  });
});
