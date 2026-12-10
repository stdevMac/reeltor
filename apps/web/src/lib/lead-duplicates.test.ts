import { describe, expect, it } from 'vitest';
import { duplicateKeys, scoreDuplicatePair } from './lead-duplicates';

const wa = {
  id: 'a',
  buyerJid: '5491122223333@s.whatsapp.net',
  buyerName: 'Ana Gomez',
  preferences: { neighborhoods: ['Palermo'] },
};
const web = {
  id: 'b',
  buyerJid: 'web:8f0c4d2e-0000-4000-8000-000000000000',
  buyerName: 'Ana Gomez',
  preferences: { phone: '+5491122223333', neighborhoods: ['Palermo'] },
};

describe('duplicate detection', () => {
  it('keys a WhatsApp lead on its phone digits', () => {
    expect(duplicateKeys(wa).phones).toContain('5491122223333');
  });

  it('keys a web lead on preferences.phone, not its synthetic jid', () => {
    expect(duplicateKeys(web).phones).toContain('5491122223333');
    expect(duplicateKeys(web).phones).not.toContain('8f0c4d2e');
  });

  it('scores a phone match as certain', () => {
    expect(scoreDuplicatePair(wa, web)).toEqual({ score: 100, reason: 'phone' });
  });

  it('scores a name-only match as a suggestion, never certain', () => {
    const other = { ...web, preferences: { neighborhoods: ['Palermo'] } };
    expect(scoreDuplicatePair(wa, other).score).toBeLessThan(100);
    expect(scoreDuplicatePair(wa, other).score).toBeGreaterThan(0);
  });

  it('never matches two different people with different names and phones', () => {
    expect(
      scoreDuplicatePair(wa, {
        id: 'c',
        buyerJid: 'web:x',
        buyerName: 'Juan Perez',
        preferences: {},
      }).score,
    ).toBe(0);
  });

  it('ignores national formatting differences in phone numbers', () => {
    const withSpaces = { ...web, preferences: { phone: '+54 9 11 2222 3333' } };
    expect(scoreDuplicatePair(wa, withSpaces).score).toBe(100);
  });
});
