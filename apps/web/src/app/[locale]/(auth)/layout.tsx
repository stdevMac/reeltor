import { type ReactNode } from 'react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Check } from '@phosphor-icons/react/dist/ssr';
import { RouteMessagesProvider } from '@/components/route-messages';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

// Auth pages must never be indexed: a login/sign-up form in SERPs is noise and
// burns crawl budget. robots.txt already disallows the paths, but it's only
// advisory — declare noindex at the metadata level too (defence in depth).
// Set on the route-group layout so every (auth) child inherits it.
// The locale root layout sets `alternates.canonical` to the locale home; on a
// noindex auth page that would tell crawlers "sign-in IS the home page". Clear
// it here (nested `alternates` replaces the parent's wholesale).
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

/**
 * Split-screen auth shell. Left half is an editorial Buenos Aires interior
 * with the value proposition layered over a canvas-gradient fade (matching
 * the marketing image strip). Right half hosts the form (`children`). The
 * panel collapses entirely below `lg` — mobile gets a compact brand lockup
 * above the form instead.
 */
export default async function AuthLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'auth.panel' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  if (instance.needsSetup) {
    redirect(`/${locale}/setup`);
  }
  const brand = instance.productName || 'Realtor';
  const customLogo =
    instance.logoUrl && (/^https?:\/\//i.test(instance.logoUrl.trim()) || instance.logoUrl.trim().startsWith('/'))
      ? instance.logoUrl.trim()
      : null;
  const homeHref = `/${locale}`;
  const points = ['first', 'second', 'third'] as const;

  return (
    <RouteMessagesProvider route="auth" locale={locale}>
    <div className="grid min-h-[100dvh] grid-cols-1 bg-canvas lg:grid-cols-[1.05fr_1fr]">
      {/* ---------- Editorial panel (desktop only) ---------- */}
      <aside className="relative hidden overflow-hidden lg:block">
        <Image
          src="/images/auth/buenos-aires-interior.png"
          alt=""
          fill
          sizes="55vw"
          priority
          className="object-cover"
        />
        {/* Fade the photo into the form column on the right, and darken the
            bottom so the value props stay legible. Tinted to the canvas hue. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-canvas/30 via-canvas/10 to-canvas"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-canvas via-canvas/40 to-transparent"
        />

        <div className="relative flex h-full flex-col justify-between p-12 xl:p-16">
          <Link
            href={homeHref}
            className="inline-flex items-center gap-2.5 text-neutral-100 transition hover:text-sand-100"
          >
            {customLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={customLogo}
                alt=""
                aria-hidden="true"
                className="h-8 w-auto max-w-[130px] object-contain"
              />
            ) : (
              <Image
                src="/brand/reeltor-mark.svg"
                alt=""
                width={32}
                height={32}
                aria-hidden="true"
                className="h-8 w-8"
              />
            )}
            <span className="font-display text-[20px] font-semibold tracking-tighter">
              {brand}
            </span>
          </Link>

          <div className="max-w-[30rem]">
            <h2 className="font-display text-balance text-[30px] font-medium leading-[1.1] tracking-tight text-sand-100 xl:text-[36px]">
              {t('title')}
            </h2>
            <ul className="mt-8 flex flex-col gap-4">
              {points.map((p) => (
                <li key={p} className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-sand-300/30 bg-sand-300/10">
                    <Check weight="bold" className="h-3 w-3 text-sand-200" />
                  </span>
                  <span className="text-[14.5px] leading-relaxed text-neutral-300">
                    {t(`points.${p}` as 'points.first')}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-10 text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400">
              {t('proofLine')}
            </p>
          </div>
        </div>
      </aside>

      {/* ---------- Form column ---------- */}
      <main className="relative flex flex-col items-center justify-center px-6 py-12 sm:px-10 md:py-16">
        {/* Compact brand lockup — only shown when the panel is hidden. */}
        <Link
          href={homeHref}
          className="mb-12 inline-flex items-center gap-2.5 text-neutral-100 transition hover:text-sand-100 lg:hidden"
        >
          {customLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={customLogo}
              alt=""
              aria-hidden="true"
              className="h-7 w-auto max-w-[120px] object-contain"
            />
          ) : (
            <Image
              src="/brand/reeltor-mark.svg"
              alt=""
              width={28}
              height={28}
              aria-hidden="true"
              className="h-7 w-7"
            />
          )}
          <span className="font-display text-[19px] font-semibold tracking-tighter">
            {t('kicker', { brand })}
          </span>
        </Link>

        {children}
      </main>
    </div>
    </RouteMessagesProvider>
  );
}
