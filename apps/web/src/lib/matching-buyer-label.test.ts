import { describe, expect, it } from 'vitest';
import { matchingBuyerLabel } from './matching-buyer-label';

describe('matchingBuyerLabel', () => {
  it('does not leak a raw WhatsApp JID or web: session id', () => {
    expect(
      matchingBuyerLabel({
        buyerJid: '5491133334444@s.whatsapp.net',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('+5491133334444');
    expect(
      matchingBuyerLabel({
        buyerJid: 'web:seed_buyer_priya',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('Web visitor');
    expect(
      matchingBuyerLabel({
        buyerJid: 'web:seed_buyer_priya',
        buyerName: 'Camila',
        webFallback: 'Web visitor',
      }),
    ).toBe('Camila');
    expect(
      matchingBuyerLabel({
        buyerJid: '5491133334444:12@s.whatsapp.net',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('+5491133334444');
    expect(
      matchingBuyerLabel({
        buyerJid: 'not-a-phone@lid',
        buyerName: null,
        webFallback: 'Web visitor',
      }),
    ).toBe('Web visitor');
  });
});
