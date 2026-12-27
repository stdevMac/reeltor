import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

const ctor = vi.hoisted(() => vi.fn());
vi.mock('next/og', () => ({
  ImageResponse: class {
    constructor(el: unknown, opts: unknown) {
      ctor(el, opts);
    }
  },
}));

// Resolve real catalog strings so the cards are exercised with the copy that
// ships, including ICU placeholders.
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => {
    const catalog = ({ en, 'es-AR': es, 'pt-BR': pt } as Record<string, unknown>)[locale] as Record<string, unknown>;
    const ns = namespace.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown>)[k], catalog) as Record<string, unknown>;
    return (key: string, vars?: Record<string, string | number>) => {
      const raw = key.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown>)[k], ns);
      if (typeof raw !== 'string') throw new Error(`missing ${namespace}.${key} (${locale})`);
      return raw.replace(/\{(\w+)\}/g, (_, v: string) => String(vars?.[v] ?? `{${v}}`));
    };
  },
}));

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: async () => ({ productName: 'Casa Norte' }),
}));

import DemoImage from '@/app/[locale]/demo/opengraph-image';
import DemoListingImage from '@/app/[locale]/demo/[slug]/opengraph-image';
import HelpImage from '@/app/[locale]/(marketing)/help/opengraph-image';
import HelpArticleImage from '@/app/[locale]/(marketing)/help/[slug]/opengraph-image';
import { MarketingOgCard } from './marketing-card';

type CardEl = ReactElement<Parameters<typeof MarketingOgCard>[0]>;

function lastCard(): CardEl {
  const call = ctor.mock.calls.at(-1) as [CardEl, { width: number; height: number }];
  expect(call[1]).toMatchObject({ width: 1200, height: 630 });
  expect(call[0].type).toBe(MarketingOgCard);
  return call[0];
}

describe('marketing OG cards', () => {
  beforeEach(() => ctor.mockClear());

  it.each(['en', 'es-AR', 'pt-BR'])('demo hub (%s) fans three catalogue covers', async (locale) => {
    await DemoImage({ params: Promise.resolve({ locale }) });
    const card = lastCard();
    expect(card.props.title.length).toBeGreaterThan(8);
    expect(card.props.photos).toHaveLength(3);
    for (const url of card.props.photos ?? []) {
      expect(url).toMatch(/^(\/api\/media\/|https?:\/\/|data:image\/)/);
    }
    expect(card.props.chips?.[0]).not.toContain('{count}');
  });

  it.each(['en', 'es-AR', 'pt-BR'])('demo listing (%s) shows the localized address, price and cover', async (locale) => {
    await DemoListingImage({ params: Promise.resolve({ locale, slug: 'demo-palermo-soho-loft' }) });
    const card = lastCard();
    expect(card.props.title).toMatch(/Palermo Soho/);
    expect(card.props.chips?.[0]).toMatch(/24/);
    expect(card.props.photos).toHaveLength(1);
  });

  it('unknown demo slug falls back to the hub card', async () => {
    await DemoListingImage({ params: Promise.resolve({ locale: 'en', slug: 'nope' }) });
    expect(lastCard().props.photos ?? []).toHaveLength(0);
  });

  it('help hub and article cards carry their own titles', async () => {
    await HelpImage({ params: Promise.resolve({ locale: 'en' }) });
    expect(lastCard().props.title).toBe(en.help.indexTitle);
    await HelpArticleImage({ params: Promise.resolve({ locale: 'en', slug: 'connect-whatsapp' }) });
    expect(lastCard().props.title).not.toBe(en.help.indexTitle);
  });
});

describe('MarketingOgCard', () => {
  it.each([DemoImage, HelpImage])('draws the instance name, not the upstream one', async (Image) => {
    await Image({ params: Promise.resolve({ locale: 'en' }) });
    const drawn = JSON.stringify(MarketingOgCard(lastCard().props));
    expect(drawn).toContain('Casa Norte');
    expect(drawn).not.toContain('REALTOR');
  });

  it('drops non-https photo URLs so Satori never sees a relative path', () => {
    const el = MarketingOgCard({ brand: 'b', eyebrow: 'x', title: 'y', photos: ['/api/dev-asset/a.jpg'] });
    expect(JSON.stringify(el)).not.toContain('dev-asset');
  });
});
