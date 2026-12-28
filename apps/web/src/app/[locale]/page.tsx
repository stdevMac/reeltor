import Link from 'next/link';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { agentProfile, db, listings, needsInitialSetup } from '@reeltor/db';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { auth } from '@/auth';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { loadAgentProfilePage } from '@/lib/public-page-loaders';
import { AgentProfileView } from '@/components/public/agent-profile-view';
import { RouteMessagesProvider } from '@/components/route-messages';
import { buildLocaleAlternates, publicOrigin } from '@/lib/public-url';
import { buildPublicOpenGraph, PUBLIC_ROBOTS } from '@/lib/seo-og';
import {
  itemListJsonLd,
  organizationJsonLd,
  serializeJsonLd,
  websiteJsonLd,
} from '@/lib/structured-data';
import { getPublicAgentProfile } from '@reeltor/listings';

export const dynamic = 'force-dynamic';

const DEMO_SLUG = 'reeltor-demo';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  const [instance, tSetup] = await Promise.all([
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
    getTranslations({ locale, namespace: 'setup' }),
  ]);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const alternates = buildLocaleAlternates(locale, '');

  // If a single primary agent storefront is served directly at /, surface
  // their rich title/bio/OG instead of a bare brand string.
  let primarySlug = instance.primaryAgent;
  if (!primarySlug) {
    const published = await db
      .select({ slug: agentProfile.slug })
      .from(agentProfile)
      .where(ne(agentProfile.slug, DEMO_SLUG))
      .limit(2)
      .catch(() => []);
    if (published.length === 1 && published[0]) {
      primarySlug = published[0].slug;
    }
  }

  if (primarySlug) {
    const profile = await getPublicAgentProfile(primarySlug).catch(() => null);
    if (profile) {
      const context = [profile.specialty, profile.city].filter(Boolean).join(' · ');
      const title = context
        ? `${profile.displayName} · ${context}`
        : profile.displayName;
      const description =
        profile.bio?.trim() || `${profile.displayName} · ${brand}`;
      return {
        title: { absolute: title },
        description,
        alternates,
        openGraph: {
          title,
          description,
          type: 'website',
          url: alternates.canonical,
          ...buildPublicOpenGraph(locale, brand),
        },
        robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
        twitter: { card: 'summary_large_image', title, description },
      };
    }
  }

  const description = tSetup('storefrontDirectory.subtitle');
  return {
    title: { absolute: brand },
    description,
    alternates,
    openGraph: {
      title: brand,
      description,
      type: 'website',
      url: alternates.canonical,
      ...buildPublicOpenGraph(locale, brand),
    },
    robots: { index: true, follow: true, ...PUBLIC_ROBOTS },
    twitter: { card: 'summary_large_image', title: brand, description },
  };
}

export default async function StorefrontRootPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  // 1. Uninitialized instance (COUNT(users) === 0) → First-Run Setup Wizard.
  const setupNeeded = await needsInitialSetup().catch(() => false);
  if (setupNeeded) {
    redirect(`/${locale}/setup`);
  }

  const [instance, tListings, tPublic, tSetup, tCommon, tNav] = await Promise.all([
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'setup' }),
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'nav' }),
  ]);
  const productBrand = instance.productName || 'Realtor';
  const orgBrand = instance.companyName || productBrand;
  const hostOrigin = publicOrigin();
  const siteOrgJsonLd = (
    <>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(
            organizationJsonLd(hostOrigin, {
              brand: orgBrand,
              supportEmail: instance.supportEmail,
              logoUrl: instance.logoUrl,
            }),
          ),
        }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(websiteJsonLd(hostOrigin, { brand: orgBrand })),
        }}
      />
    </>
  );

  // 2. PRIMARY_AGENT explicitly configured → render that storefront directly at /.
  if (instance.primaryAgent) {
    const res = await loadAgentProfilePage({
      slug: instance.primaryAgent,
      includeDemo: false,
      tPublic,
    });
    if (res.kind === 'ok') {
      return (
        <RouteMessagesProvider route="public" locale={locale}>
          {siteOrgJsonLd}
          <AgentProfileView
            data={res.data}
            locale={locale}
            slug={res.data.profile.slug}
            t={{ listings: tListings, public: tPublic }}
            brand={orgBrand}
            aiConfigured={instance.capabilities.ai}
          />
        </RouteMessagesProvider>
      );
    }
  }

  // 3. Query published agent profiles (excluding demo agent).
  const agents = await db
    .select({
      userId: agentProfile.userId,
      slug: agentProfile.slug,
      displayName: agentProfile.displayName,
      bio: agentProfile.bio,
      specialty: agentProfile.specialty,
      city: agentProfile.city,
      avatarR2Key: agentProfile.avatarR2Key,
      activeListingCount: sql<number>`(
        SELECT count(*)::int FROM ${listings}
        WHERE ${listings.userId} = ${agentProfile.userId}
          AND ${listings.isPublished} = true
          AND ${listings.status} = 'active'
          AND ${listings.isSample} = false
          AND ${listings.isDemo} = false
      )`,
    })
    .from(agentProfile)
    .where(and(ne(agentProfile.slug, DEMO_SLUG)))
    .orderBy(asc(agentProfile.displayName));

  // Sort agents with active listings first, then alphabetically by display name.
  agents.sort(
    (a, b) =>
      b.activeListingCount - a.activeListingCount ||
      a.displayName.localeCompare(b.displayName),
  );
  const allAgentsEmpty = agents.every((a) => a.activeListingCount === 0);

  // Single published agent → render their storefront directly at /.
  if (agents.length === 1 && agents[0]) {
    const res = await loadAgentProfilePage({
      slug: agents[0].slug,
      includeDemo: false,
      tPublic,
    });
    if (res.kind === 'ok') {
      return (
        <RouteMessagesProvider route="public" locale={locale}>
          {siteOrgJsonLd}
          <AgentProfileView
            data={res.data}
            locale={locale}
            slug={res.data.profile.slug}
            t={{ listings: tListings, public: tPublic }}
            brand={orgBrand}
            aiConfigured={instance.capabilities.ai}
          />
        </RouteMessagesProvider>
      );
    }
  }

  // 4. Zero published agents (users exist) → dashboard if signed in, else sign-in.
  if (agents.length === 0) {
    const session = await auth().catch(() => null);
    if (session?.user?.id) {
      redirect(`/${locale}/app`);
    }
    redirect(`/${locale}/sign-in`);
  }

  // 5. Multiple published agents → clean brokerage / agent directory.
  const session = await auth().catch(() => null);
  const brand = instance.companyName || instance.productName || 'Realtor';
  const agentsWithAvatars = await Promise.all(
    agents.map(async (a) => {
      let avatarUrl: string | null = null;
      if (a.avatarR2Key) {
        try {
          avatarUrl = await publicDownload(a.avatarR2Key, 3600);
        } catch {
          avatarUrl = null;
        }
      }
      return { ...a, avatarUrl };
    }),
  );

  const directoryListJsonLd = serializeJsonLd(
    itemListJsonLd(
      brand,
      agentsWithAvatars.map((a) => ({
        name: a.displayName,
        url: `${hostOrigin}/${locale}/u/${a.slug}`,
        image: a.avatarUrl,
      })),
    ),
  );

  return (
    <RouteMessagesProvider route="public" locale={locale}>
      {siteOrgJsonLd}
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: directoryListJsonLd }}
      />
      <div className="min-h-[100dvh] bg-canvas text-neutral-100">
        <header className="sticky top-0 z-20 border-b border-white/[0.08] bg-canvas/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-[1160px] items-center justify-between px-6 py-4">
            <Link
              href={`/${locale}`}
              className="flex items-center gap-3 font-display text-lg font-semibold tracking-tight text-neutral-50"
            >
              {instance.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={instance.logoUrl}
                  alt={brand}
                  className="h-8 w-auto max-w-[140px] object-contain"
                />
              ) : null}
              <span>{brand}</span>
            </Link>
            <div className="flex items-center gap-3">
              {session?.user?.id ? (
                <Link
                  href={`/${locale}/app`}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-sand-200 px-4 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  <span>{tNav('home')}</span>
                  <ArrowRight size={14} weight="bold" aria-hidden="true" />
                </Link>
              ) : (
                <Link
                  href={`/${locale}/sign-in`}
                  className="inline-flex min-h-11 items-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.24] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  {tCommon('signIn')}
                </Link>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1160px] px-6 py-14 md:py-20">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-sand-300">
              {instance.companyName ? instance.productName : tSetup('storefrontDirectory.title')}
            </p>
            <h1 className="mt-3 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
              {brand}
            </h1>
            <p className="mt-3 text-base leading-relaxed text-neutral-400">
              {tSetup('storefrontDirectory.subtitle')}
            </p>
          </div>

          {allAgentsEmpty && (
            <div className="mt-8 rounded-2xl border border-white/[0.08] bg-surface px-5 py-4 text-sm text-neutral-300">
              {tSetup('storefrontDirectory.emptyBody')}
            </div>
          )}

          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {agentsWithAvatars.map((agent) => {
              const subtitle = [agent.specialty, agent.city].filter(Boolean).join(' · ');
              const initials = agent.displayName
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((p) => p[0]?.toUpperCase() ?? '')
                .join('');
              return (
                <Link
                  key={agent.slug}
                  href={`/${locale}/u/${agent.slug}`}
                  className="group flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-surface p-6 transition-colors duration-150 ease-out hover:border-sand-300/35 hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  <div>
                    <div className="flex items-center gap-3.5">
                      <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-surface-elevated font-display text-base font-semibold text-sand-100">
                        {agent.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={agent.avatarUrl}
                            alt={agent.displayName}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          initials || '?'
                        )}
                      </span>
                      <div className="min-w-0">
                        <h2 className="truncate font-display text-lg font-medium text-neutral-50 transition-colors duration-150 ease-out group-hover:text-sand-100">
                          {agent.displayName}
                        </h2>
                        {subtitle && (
                          <p className="truncate text-sm text-neutral-400">
                            {subtitle}
                          </p>
                        )}
                      </div>
                    </div>
                    {agent.bio && (
                      <p className="mt-4 line-clamp-3 text-sm leading-relaxed text-neutral-300">
                        {agent.bio}
                      </p>
                    )}
                  </div>
                  <div className="mt-5 flex items-center justify-between border-t border-white/[0.06] pt-4 text-xs">
                    <span className="font-mono tabular-nums text-neutral-400">
                      {tListings('count', { count: agent.activeListingCount })}
                    </span>
                    <span className="inline-flex items-center gap-1 font-medium text-sand-200">
                      <span>{tSetup('storefrontDirectory.viewListings')}</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        </main>

        <footer className="border-t border-white/[0.08] py-8">
          <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-neutral-400">
            <span className="tabular-nums">
              © {new Date().getFullYear()} {brand}
            </span>
            <div className="flex items-center gap-5">
              {instance.supportEmail && (
                <a
                  href={`mailto:${instance.supportEmail}`}
                  className="inline-flex min-h-10 items-center transition-colors duration-150 ease-out hover:text-neutral-100"
                >
                  {instance.supportEmail}
                </a>
              )}
              <Link
                href={`/${locale}/sign-in`}
                className="inline-flex min-h-10 items-center transition-colors duration-150 ease-out hover:text-neutral-100"
              >
                {tSetup('storefrontDirectory.signInCta')}
              </Link>
            </div>
          </div>
        </footer>
      </div>
    </RouteMessagesProvider>
  );
}
