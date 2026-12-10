import { describe, it, expect } from 'vitest';
import { buildWhatsAppShareText, buildWaHref } from './share-text';
describe('buildWhatsAppShareText', () => {
  it('combines address and url', () => {
    expect(buildWhatsAppShareText({ address: 'Av. Cabildo 1200', url: 'https://x.co/v/abc' }))
      .toBe('Av. Cabildo 1200 · https://x.co/v/abc');
  });
  it('omits the dash when address is empty', () => {
    expect(buildWhatsAppShareText({ address: '', url: 'https://x.co/v/abc' })).toBe('https://x.co/v/abc');
  });
});
describe('buildWaHref', () => {
  it('targets a number when phone digits given', () => {
    expect(buildWaHref({ phoneDigits: '5491122334455', text: 'hi there' })).toBe('https://wa.me/5491122334455?text=hi%20there');
  });
  it('uses the shareless form when no phone', () => {
    expect(buildWaHref({ text: 'hi there' })).toBe('https://wa.me/?text=hi%20there');
  });
  it('strips non-digits from phone', () => {
    expect(buildWaHref({ phoneDigits: '+54 9 11 2233-4455', text: 'x' })).toBe('https://wa.me/5491122334455?text=x');
  });
});
