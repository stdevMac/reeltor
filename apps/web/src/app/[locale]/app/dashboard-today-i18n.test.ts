import { describe, it, expect } from 'vitest';
import en from '@reeltor/i18n/messages/en.json';
import es from '@reeltor/i18n/messages/es-AR.json';
import pt from '@reeltor/i18n/messages/pt-BR.json';

describe('dashboard.today i18n', () => {
  for (const [name, m] of [['en', en], ['es', es], ['pt', pt]] as const) {
    it(`${name} has the Hoy card strings`, () => {
      const t = (m as any).dashboard.today;
      expect(t.title).toBeTruthy();
      expect(t.viewingsTitle).toBeTruthy();
      expect(t.noViewings).toBeTruthy();
      expect(t.overnightLeads).toBeTruthy();
      expect(t.overnightMessages).toBeTruthy();
      expect(t.since).toBeTruthy();
    });
  }
});

describe('dashboard.recent empty-state i18n', () => {
  for (const [name, m] of [['en', en], ['es', es], ['pt', pt]] as const) {
    it(`${name} has the recent-conversation empty CTAs`, () => {
      const t = (m as any).dashboard.recent;
      expect(t.emptyTitle).toBeTruthy();
      expect(t.emptyBody).toBeTruthy();
      expect(t.emptyCtaShare).toBeTruthy();
      expect(t.emptyCtaWhatsapp).toBeTruthy();
      expect(t.emptyCtaListing).toBeTruthy();
    });
  }
});
