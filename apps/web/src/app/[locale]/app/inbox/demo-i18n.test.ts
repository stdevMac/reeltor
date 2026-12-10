import { describe, it, expect } from 'vitest';
import en from '@reeltor/i18n/messages/en.json';
import es from '@reeltor/i18n/messages/es-AR.json';
import pt from '@reeltor/i18n/messages/pt-BR.json';

describe('inbox demo i18n', () => {
  for (const [name, m] of [['en', en], ['es', es], ['pt', pt]] as const) {
    it(`${name} has demo badge + clear strings`, () => {
      const i = (m as any).inbox;
      expect(i.demoBadge).toBeTruthy();
      expect(i.clearDemo).toBeTruthy();
      expect(i.clearDemoConfirm).toBeTruthy();
    });
  }
});
