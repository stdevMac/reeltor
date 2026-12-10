import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import esARMessages from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

type AnyMessages = Record<string, unknown>;

const CATALOGS: Record<string, AnyMessages> = {
  en: enMessages as AnyMessages,
  'es-AR': esARMessages as AnyMessages,
  'pt-BR': ptBRMessages as AnyMessages,
};

function resolve(messages: AnyMessages, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, messages);
}

const getInstanceConfigMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: getInstanceConfigMock,
}));

vi.mock('next-intl/server', () => ({
  getMessages: async () => ({}),
  // layout.tsx calls this for SSG locale binding; a no-op is enough here.
  setRequestLocale: () => {},
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: string;
    namespace?: string;
  }) => {
    const catalog = CATALOGS[locale];
    if (!catalog) throw new Error(`unknown test locale ${locale}`);
    return (key: string) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const value = resolve(catalog, fullKey);
      if (typeof value !== 'string') {
        throw new Error(`missing translation key ${fullKey} for locale ${locale}`);
      }
      return value;
    };
  },
}));

vi.mock('geist/font/sans', () => ({
  GeistSans: { variable: 'font-sans-test' },
}));

vi.mock('geist/font/mono', () => ({
  GeistMono: { variable: 'font-mono-test' },
}));

// The root layout pulls self-hosted Fraunces via `next/font/local`. Next's
// compiler transforms that import at build time; under vitest it is
// untransformed, so stub it the same way the geist fonts are.
vi.mock('next/font/local', () => ({
  default: () => ({ variable: 'font-fraunces-test' }),
}));

import { generateMetadata, generateViewport } from '../src/app/[locale]/layout';

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

async function readPublicAsset(relativePath: string): Promise<Buffer> {
  return readFile(new URL(`../public/${relativePath}`, import.meta.url));
}

function makeInstanceConfig(overrides: Partial<{ productName: string; appUrl: string }> = {}) {
  return {
    productName: overrides.productName ?? 'Realtor',
    companyName: null,
    legalEntity: null,
    logoUrl: null,
    brandColor: null,
    supportEmail: null,
    securityEmail: null,
    legalTermsUrl: null,
    legalPrivacyUrl: null,
    primaryAgent: null,
    appUrl: overrides.appUrl ?? 'https://brokerage.example',
    registrationMode: 'invite' as const,
    needsSetup: false,
    authProviders: { credentials: true as const, google: false, email: false },
    captcha: { provider: 'none' as const },
    capabilities: {
      ai: false,
      videoEngine: 'slideshow' as const,
      tts: 'none' as const,
      messaging: { web: true as const, telegram: false, whatsapp: 'disabled' as const },
    },
  };
}

beforeEach(() => {
  getInstanceConfigMock.mockReset();
  getInstanceConfigMock.mockResolvedValue(makeInstanceConfig());
});

describe('SEO metadata and install assets', () => {
  it('uses product-current homepage metadata and the dedicated 1200x630 social card', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({ locale: 'en' }),
    });

    const expectedTitle = resolve(CATALOGS.en, 'meta.title') as string;
    const expectedDescription = resolve(CATALOGS.en, 'meta.description') as string;

    // Title is a template object so authed app pages can set "<Page> · <Brand>".
    expect(metadata.title).toEqual({
      default: expectedTitle,
      template: '%s · Realtor',
    });
    expect(metadata.description).toBe(expectedDescription);
    expect(metadata.manifest).toBe('/manifest.webmanifest');
    expect(metadata.applicationName).toBe('Realtor');
    expect(generateViewport()).toEqual({ themeColor: '#0C0B0A' });
    expect(metadata.openGraph).toMatchObject({
      siteName: 'Realtor',
      type: 'website',
      images: [
        {
          url: '/images/seo/reeltor-og.png',
          width: 1200,
          height: 630,
          alt: 'Realtor',
        },
      ],
    });
    expect(metadata.twitter).toMatchObject({
      card: 'summary_large_image',
      images: ['/images/seo/reeltor-og.png'],
    });
    expect(metadata.alternates?.languages?.['x-default']).toBe('/es-AR');
    expect(metadata.openGraph?.alternateLocale).toEqual(['es_AR', 'pt_BR']);
  });

  it('derives metadataBase and og:url consistently from instance appUrl (no host divergence)', async () => {
    getInstanceConfigMock.mockResolvedValueOnce(
      makeInstanceConfig({ appUrl: 'https://homes.example.org/ignored-path' }),
    );
    const metadata = await generateMetadata({
      params: Promise.resolve({ locale: 'en' }),
    });
    expect(metadata.openGraph?.url).toBe('https://homes.example.org/en');
    expect(metadata.metadataBase?.toString()).toBe('https://homes.example.org/');
  });

  it('declares a complete PWA manifest with maskable and app icons', async () => {
    const { default: manifest } = await import('../src/app/manifest');

    expect(await manifest()).toMatchObject({
      name: 'Realtor',
      short_name: 'Realtor',
      // Locale-less: middleware adds NEXT_LOCALE so the installed app opens the
      // dashboard in the agent's language rather than a fixed marketing locale.
      start_url: '/app',
      display: 'standalone',
      background_color: '#0C0B0A',
      theme_color: '#0C0B0A',
      icons: expect.arrayContaining([
        expect.objectContaining({
          src: '/icon-192.png',
          sizes: '192x192',
          type: 'image/png',
        }),
        expect.objectContaining({
          src: '/icon-512.png',
          sizes: '512x512',
          type: 'image/png',
        }),
        expect.objectContaining({
          src: '/maskable-icon-512.png',
          sizes: '512x512',
          purpose: 'maskable',
        }),
      ]),
    });
  });

  it('ships raster favicons, app icons, and a correctly sized OG image', async () => {
    const expectedPngSizes: Record<string, { width: number; height: number }> = {
      'favicon-16x16.png': { width: 16, height: 16 },
      'favicon-32x32.png': { width: 32, height: 32 },
      'apple-touch-icon.png': { width: 180, height: 180 },
      'icon-192.png': { width: 192, height: 192 },
      'icon-512.png': { width: 512, height: 512 },
      'maskable-icon-512.png': { width: 512, height: 512 },
      'images/seo/reeltor-og-background.png': { width: 1200, height: 630 },
      'images/seo/reeltor-og.png': { width: 1200, height: 630 },
    };

    for (const [asset, expected] of Object.entries(expectedPngSizes)) {
      const bytes = await readPublicAsset(asset);
      expect(pngDimensions(bytes), asset).toEqual(expected);
    }

    const ico = await readPublicAsset('favicon.ico');
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(2);

    const svg = await readPublicAsset('brand/reeltor-mark.svg');
    expect(svg.toString('utf8')).toContain('viewBox="0 0 512 512"');
    expect(svg.toString('utf8')).toContain('data-mark="building-chat"');
    expect(svg.toString('utf8')).not.toContain('M142 126h132');

    const ogSvg = await readPublicAsset('images/seo/reeltor-og.svg');
    expect(ogSvg.toString('utf8')).toContain('./reeltor-og-background.png');
    expect(ogSvg.toString('utf8')).toContain('YOUR AI MULTIPLIER');
  });
});
