import '../globals.css';
import type { Metadata, Viewport } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import localFont from 'next/font/local';

const fraunces = localFont({
  src: [
    { path: '../fonts/fraunces-latin-ext.woff2', style: 'normal' },
    { path: '../fonts/fraunces-latin.woff2', style: 'normal' },
  ],
  display: 'swap',
  variable: '--font-fraunces',
});
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { isLocale, type Locale, type Messages } from '@reeltor/i18n';
import {
  DEFAULT_PUBLIC_INSTANCE_CONFIG,
  InstanceProvider,
} from '@/components/instance-provider';
import { CommercialTopBanner } from '@/components/commercial-top-banner';
import { getInstanceConfig } from '@/lib/instance-config';
import { getSettings } from '@reeltor/db';
import {
  GLOBAL_CLIENT_NAMESPACES,
  pickClientMessages,
} from '@/lib/client-messages';

const OG_IMAGE = '/images/seo/reeltor-og.png';

const OG_LOCALE: Record<Locale, string> = {
  'es-AR': 'es_AR',
  en: 'en_US',
  'pt-BR': 'pt_BR',
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DEFAULT_BRAND_ACCENT = '#E7CC8B';

function parseHexRgb(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function mixWithWhite(rgb: [number, number, number], amount: number): string {
  const [r, g, b] = rgb.map((c) => Math.round(c + (255 - c) * amount)) as [number, number, number];
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function buildBrandAccentTheme(brandColor: string | null) {
  const trimmed = brandColor?.trim() ?? '';
  if (!HEX_COLOR_RE.test(trimmed)) return null;
  const hex = trimmed.toUpperCase();
  const rgb = parseHexRgb(hex);
  const lum = relativeLuminance(rgb);
  const ink = lum > 0.32 ? '#0a0a0a' : '#fafafa';
  const hover = mixWithWhite(rgb, 0.16);
  const soft = lum < 0.25 ? mixWithWhite(rgb, 0.45) : mixWithWhite(rgb, 0.24);
  return {
    hex,
    rgb: `${rgb[0]} ${rgb[1]} ${rgb[2]}`,
    hover,
    soft,
    ink,
  };
}

function safeOrigin(appUrl: string): URL {
  try {
    return new URL(new URL(appUrl).origin);
  } catch {
    return new URL('http://localhost:3000');
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!isLocale(locale)) return {};
  const [t, instance, seoSettings] = await Promise.all([
    getTranslations({ locale, namespace: 'meta' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
    getSettings(['GOOGLE_SITE_VERIFICATION', 'BING_SITE_VERIFICATION']).catch(
      () => ({} as Record<string, string | undefined>),
    ),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const origin = safeOrigin(instance.appUrl);
  const title = t('title', { brand });
  const description = t('description', { brand });
  const googleVerification = seoSettings.GOOGLE_SITE_VERIFICATION?.trim();
  const bingVerification = seoSettings.BING_SITE_VERIFICATION?.trim();
  const verification: Metadata['verification'] =
    googleVerification || bingVerification
      ? {
          ...(googleVerification ? { google: googleVerification } : {}),
          ...(bingVerification ? { other: { 'msvalidate.01': bingVerification } } : {}),
        }
      : undefined;
  return {
    metadataBase: origin,
    title: { default: title, template: `%s · ${brand}` },
    description,
    applicationName: brand,
    manifest: '/manifest.webmanifest',
    ...(verification ? { verification } : {}),
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/favicon.svg', type: 'image/svg+xml' },
        { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
        { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      ],
      apple: [
        { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      ],
      shortcut: ['/favicon.ico'],
    },
    alternates: {
      canonical: `/${locale}`,
      languages: {
        'es-AR': '/es-AR',
        en: '/en',
        'pt-BR': '/pt-BR',
        'x-default': '/es-AR',
      },
      types: {
        'application/rss+xml': `${origin.origin}/feed.xml`,
        'application/feed+json': `${origin.origin}/feed.json`,
        'text/markdown': `${origin.origin}/llms.txt`,
      },
    },
    openGraph: {
      title,
      description,
      url: `${origin.origin}/${locale}`,
      siteName: brand,
      locale: OG_LOCALE[locale as Locale],
      alternateLocale: Object.values(OG_LOCALE).filter((l) => l !== OG_LOCALE[locale as Locale]),
      type: 'website',
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: brand }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [OG_IMAGE],
    },
  };
}

export function generateViewport(): Viewport {
  return {
    themeColor: '#0a0a0a',
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  setRequestLocale(locale);
  const [allMessages, instanceConfig] = await Promise.all([
    getMessages() as Promise<Messages>,
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const messages = pickClientMessages(allMessages, [...GLOBAL_CLIENT_NAMESPACES]);
  const brand = instanceConfig.companyName || instanceConfig.productName || 'Realtor';
  const brandTheme = buildBrandAccentTheme(instanceConfig.brandColor);
  const htmlStyle = {
    '--brand-accent': brandTheme?.hex ?? DEFAULT_BRAND_ACCENT,
    ...(brandTheme
      ? {
          '--brand-accent-hover': brandTheme.hover,
          '--brand-accent-soft': brandTheme.soft,
          '--brand-accent-ink': brandTheme.ink,
        }
      : {}),
  } as React.CSSProperties;

  return (
    <html
      lang={locale}
      data-scroll-behavior="smooth"
      style={htmlStyle}
      className={`${GeistSans.variable} ${GeistMono.variable} ${fraunces.variable} bg-canvas`}
    >
      <body className="grain bg-canvas font-sans text-neutral-100 antialiased selection:bg-sand-300/30 selection:text-sand-50">
        {brandTheme && (
          <style data-brand-theme="true">{`
            .bg-sand-200 { background-color: var(--brand-accent) !important; color: var(--brand-accent-ink) !important; }
            .hover\\:bg-sand-100:hover { background-color: var(--brand-accent-hover) !important; }
            .text-sand-100 { color: var(--brand-accent-soft) !important; }
            .text-sand-200 { color: var(--brand-accent) !important; }
            .text-sand-300 { color: var(--brand-accent) !important; }
            .border-sand-300\\/50, .border-sand-300\\/40, .border-sand-300\\/30, .border-sand-300\\/25 { border-color: rgb(${brandTheme.rgb} / 0.45) !important; }
            .bg-sand-300\\/15, .bg-sand-300\\/10 { background-color: rgb(${brandTheme.rgb} / 0.14) !important; }
          `}</style>
        )}
        <NextIntlClientProvider locale={locale} messages={messages}>
          <InstanceProvider config={instanceConfig}>
            <CommercialTopBanner locale={locale} brand={brand} />
            {children}
          </InstanceProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
