import { describe, it, expect } from 'vitest';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

const KEYS = ['intro','nameQ','focusQ','focusBuyer','focusListing','focusBoth',
  'whereQ','wherePlaceholder','langQ','phoneQ','phonePlaceholder','phoneHelp',
  'listingQ','listingPlaceholder','listingSkip','wowTitle','wowSubtitle',
  'wowCta','wowCtaPaid','wowCtaTeam','wowCtaViewer','next','back'];

describe('interview namespace parity (Task 5)', () => {
  for (const [name, m] of [['en', en], ['es-AR', es], ['pt-BR', pt]] as const) {
    it(`${name} has every interview key`, () => {
      const ns = (m as unknown as Record<string, Record<string, string>>).interview;
      expect(ns).toBeTruthy();
      for (const k of KEYS) expect(ns[k], `${name}.interview.${k}`).toBeTruthy();
    });
  }
});
