import { describe, expect, it, vi } from 'vitest';
import { HELP_SLUGS } from '../src/content/help';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import esARMessages from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

vi.mock('@/env', () => ({ env: { APP_URL: 'https://example.com' } }));
vi.mock('@reeltor/db', () => ({
  db: {},
  users: {},
  agentProfile: {},
  listings: {},
  videos: {},
  whatsappSessions: {},
}));

describe('help sitemap coverage', () => {
  it('emits /help and one entry per article, with locale alternates', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [],
      videoRows: [],
    });
    const index = entries.find(
      (e) => e.url === 'https://example.com/es-AR/help',
    );
    expect(index).toBeDefined();
    expect(index?.alternates?.languages?.['x-default']).toBe(
      'https://example.com/es-AR/help',
    );
    expect(index?.alternates?.languages?.['pt-BR']).toBe(
      'https://example.com/pt-BR/help',
    );
    for (const slug of HELP_SLUGS) {
      expect(
        entries.some(
          (e) => e.url === `https://example.com/es-AR/help/${slug}`,
        ),
        `missing sitemap entry for ${slug}`,
      ).toBe(true);
    }
  });
});

describe('help namespace', () => {
  const REQUIRED = [
    'metaTitle',
    'metaDescription',
    'indexTitle',
    'indexIntro',
    'related',
    'backToIndex',
    'stillStuckTitle',
    'stillStuckBody',
  ];

  for (const [name, messages] of [
    ['en', enMessages],
    ['es-AR', esARMessages],
    ['pt-BR', ptBRMessages],
  ] as const) {
    it(`${name} carries every help key`, () => {
      const ns = (messages as unknown as Record<string, Record<string, string>>).help;
      expect(ns, `${name} has no help namespace`).toBeDefined();
      for (const key of REQUIRED) {
        expect(typeof ns[key], `${name}.help.${key}`).toBe('string');
      }
    });
  }
});
