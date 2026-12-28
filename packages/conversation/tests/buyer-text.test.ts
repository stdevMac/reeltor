import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMessages, locales } from '@reeltor/i18n';
import { fillNames, introduceAi } from '../src/buyer-text';

function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  return node && typeof node === 'object' ? Object.values(node).flatMap(texts) : [];
}

describe('texts for buyers', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([...locales])('%s: leave no placeholder', (locale) => {
    const { webViewingRequest, ...ai } = getMessages(locale).ai;
    // The viewing request is the buyer's own message, with a listing and a time.
    expect(webViewingRequest.replace('{listing}', '').replace('{time}', '')).not.toContain('{');
    for (const text of texts(ai)) {
      expect(fillNames(text, { agent: 'Marcos', name: 'Sofi' })).not.toMatch(/[{}]/);
    }
    for (const aiName of [null, 'Sofi']) {
      const intro = introduceAi(locale, { agentName: 'Marcos', aiName, brand: 'Casa' });
      expect(intro).not.toMatch(/[{}]/);
      expect(intro).toContain('Marcos');
      expect(intro).toContain('Casa');
      expect(intro.includes('Sofi')).toBe(aiName !== null);
    }
  });

  it('inserts a name as it is', () => {
    expect(fillNames('{agent} ({brand})', { agent: "$& {brand} $'", brand: 'Casa' })).toBe(
      "$& {brand} $' (Casa)",
    );
  });

  it('falls back to the configured product name', () => {
    vi.stubEnv('PRODUCT_NAME', 'Casa');
    expect(fillNames('{brand}', { agent: '' })).toBe('Casa');
    vi.stubEnv('PRODUCT_NAME', ' ');
    expect(fillNames('{brand}', { agent: '' })).toBe('Realtor');
  });
});
