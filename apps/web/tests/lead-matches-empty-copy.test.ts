import { describe, expect, it } from 'vitest';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

describe('lead matched-listings empty copy', () => {
  it('does not imply adding a listing is the only way to get lead matches', () => {
    for (const messages of [en, es, pt]) {
      const copy = messages.leads.detail.matchesEmpty.toLowerCase();
      expect(copy).toMatch(/publi/);
    }
  });
});
