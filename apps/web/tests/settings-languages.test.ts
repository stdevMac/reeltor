import { describe, it, expect } from 'vitest';
import { settingsSchema } from '@/app/[locale]/app/settings/schema';

describe('settings languages validation', () => {
  const base = {
    slug: 'camila-r',
    displayName: 'Camila',
    personalWhatsappE164: '+5491133334444',
  };

  it('rejects an empty language selection with invalid_languages', () => {
    const r = settingsSchema.safeParse({ ...base, languagesCsv: '' });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.some((i) => i.message === 'invalid_languages')).toBe(true);
    }
  });

  it('accepts at least one language', () => {
    const r = settingsSchema.safeParse({ ...base, languagesCsv: 'es-AR' });
    expect(r.success).toBe(true);
  });
});
