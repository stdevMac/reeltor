import { describe, expect, it } from 'vitest';
import {
  pickConversationMergeSurvivor,
  isPhoneBuyerJid,
  isBsuidBuyerJid,
} from './conversation-merge';

describe('pickConversationMergeSurvivor', () => {
  const older = new Date('2026-01-01T00:00:00Z');
  const newer = new Date('2026-06-01T00:00:00Z');

  it('prefers phone JID over BSUID JID', () => {
    expect(
      pickConversationMergeSurvivor(
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          buyerJid: 'US.1@bsuid.kapso',
          createdAt: older,
        },
        {
          id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          buyerJid: '15551234567@s.whatsapp.net',
          createdAt: newer,
        },
      ),
    ).toEqual({
      survivorId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      mergedId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    });
  });

  it('falls back to oldest createdAt when both are phone or both BSUID', () => {
    expect(
      pickConversationMergeSurvivor(
        {
          id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          buyerJid: '1@bsuid.kapso',
          createdAt: newer,
        },
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          buyerJid: '2@bsuid.kapso',
          createdAt: older,
        },
      ),
    ).toEqual({
      survivorId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      mergedId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    });
  });

  it('no-ops when ids match', () => {
    expect(
      pickConversationMergeSurvivor(
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          buyerJid: '1@s.whatsapp.net',
          createdAt: older,
        },
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          buyerJid: '1@s.whatsapp.net',
          createdAt: older,
        },
      ),
    ).toEqual({
      survivorId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      mergedId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    });
  });

  it('classifies jid kinds', () => {
    expect(isPhoneBuyerJid('1555@s.whatsapp.net')).toBe(true);
    expect(isBsuidBuyerJid('US.1@bsuid.kapso')).toBe(true);
    expect(isPhoneBuyerJid('US.1@bsuid.kapso')).toBe(false);
  });
});
