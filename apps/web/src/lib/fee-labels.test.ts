import { describe, expect, it } from 'vitest';
import { MARKET_PROFILES } from '@reeltor/listings';
import en from '@reeltor/i18n/messages/en.json';
import es from '@reeltor/i18n/messages/es-AR.json';
import pt from '@reeltor/i18n/messages/pt-BR.json';
import { feeLabels } from './fee-labels';

describe('feeLabels', () => {
  it.each([['en', en], ['es-AR', es], ['pt-BR', pt]])('names every fee of every market in %s', (_, m) => {
    const words = m.listings.fees as Record<string, string>;
    const labels = feeLabels((key) => words[key.replace('fees.', '')]!);
    for (const { fees } of Object.values(MARKET_PROFILES)) {
      for (const { key } of fees) expect(labels[key]).toBeTruthy();
    }
  });
});
