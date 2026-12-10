import { describe, it, expect } from 'vitest';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

const INVITE_FIRST_KEYS = ['eyebrow', 'title', 'body'] as const;

describe('team.inviteFirst i18n parity', () => {
  for (const [name, m] of [
    ['en', en],
    ['es-AR', es],
    ['pt-BR', pt],
  ] as const) {
    it(`${name} has team.inviteFirst keys`, () => {
      const ns = (m as { team: { inviteFirst: Record<string, string> } }).team
        .inviteFirst;
      expect(ns).toBeTruthy();
      for (const k of INVITE_FIRST_KEYS) {
        expect(ns[k], `${name}.team.inviteFirst.${k}`).toBeTruthy();
      }
    });
  }
});
