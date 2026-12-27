import { describe, it, expect } from 'vitest';
import { isProfileComplete } from '@/lib/profile-gate';

describe('isProfileComplete', () => {
  const ok = {
    slug: 'camila-r',
    displayName: 'Camila',
    languages: ['es-AR'],
    personalWhatsappE164: '+5491133334444',
  };

  it('true for slug + name(>=2) + >=1 language + personal WhatsApp', () => {
    expect(isProfileComplete(ok)).toBe(true);
  });
  it('false when personal WhatsApp is missing when WhatsApp is enabled (default)', () => {
    expect(isProfileComplete({ ...ok, personalWhatsappE164: null })).toBe(false);
    expect(isProfileComplete({ ...ok, personalWhatsappE164: '' })).toBe(false);
    expect(isProfileComplete({ slug: ok.slug, displayName: ok.displayName, languages: ok.languages })).toBe(false);
  });
  it('true when personal WhatsApp is missing if whatsappEnabled is false', () => {
    expect(isProfileComplete({ ...ok, personalWhatsappE164: null }, { whatsappEnabled: false })).toBe(true);
    expect(isProfileComplete({ ...ok, personalWhatsappE164: '' }, { whatsappEnabled: false })).toBe(true);
    expect(
      isProfileComplete(
        { slug: ok.slug, displayName: ok.displayName, languages: ok.languages },
        { whatsappEnabled: false },
      ),
    ).toBe(true);
    expect(
      isProfileComplete(
        { ...ok, personalWhatsappE164: null, languages: [] },
        { whatsappEnabled: false },
      ),
    ).toBe(false);
  });
  it('false when languages is empty — the lockout trigger', () => {
    expect(isProfileComplete({ ...ok, languages: [] })).toBe(false);
  });
  it('false when languages is null/undefined', () => {
    expect(isProfileComplete({ ...ok, languages: null })).toBe(false);
    expect(isProfileComplete({ slug: 'x-y', displayName: 'Cam' })).toBe(false);
  });
  it('false when slug missing', () => {
    expect(isProfileComplete({ ...ok, slug: '' })).toBe(false);
  });
  it('false when displayName under 2 chars (trimmed)', () => {
    expect(isProfileComplete({ ...ok, displayName: ' A ' })).toBe(false);
  });
  it('false for null/undefined profile', () => {
    expect(isProfileComplete(null)).toBe(false);
    expect(isProfileComplete(undefined)).toBe(false);
  });
});
