import { describe, expect, it } from 'vitest';
import { workJidToE164 } from '../src/services';

// Pure unit tests (no DB) for the JID→E164 conversion that feeds the public
// listing WhatsApp CTA. The CTA must reach the AI's paired number, so a bad
// or absent JID must yield null (which hides the button) rather than a
// malformed wa.me link.
describe('workJidToE164', () => {
  it('converts a standard WhatsApp JID to E.164', () => {
    expect(workJidToE164('5491145558821@s.whatsapp.net')).toBe('+5491145558821');
  });

  it('strips a Baileys device suffix (:NN) before the @', () => {
    expect(workJidToE164('5491145558821:12@s.whatsapp.net')).toBe(
      '+5491145558821',
    );
  });

  it('returns null for null/undefined/empty', () => {
    expect(workJidToE164(null)).toBeNull();
    expect(workJidToE164(undefined)).toBeNull();
    expect(workJidToE164('')).toBeNull();
  });

  it('returns null for a non-phone (@lid) hidden JID local part', () => {
    // @lid JIDs carry an opaque id, not a dialable number — but the digit
    // length guard is what protects us; a 20-digit lid is rejected.
    expect(workJidToE164('99999999999999999999@lid')).toBeNull();
  });

  it('returns null when the local part has too few digits', () => {
    expect(workJidToE164('123@s.whatsapp.net')).toBeNull();
  });

  it('handles a bare number with no domain', () => {
    expect(workJidToE164('5491145558821')).toBe('+5491145558821');
  });
});
