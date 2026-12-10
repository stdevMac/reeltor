import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { BrandLockup } from './brand-lockup';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';

export async function MarketingFooter({
  locale,
  maxWidthClass = 'max-w-[1100px]',
}: {
  locale: string;
  maxWidthClass?: string;
}) {
  const [tCommon, tPublic, tHelp, tMeta, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'publicSite' }),
    getTranslations({ locale, namespace: 'help' }),
    getTranslations({ locale, namespace: 'meta' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  const linkClass =
    'inline-flex min-h-10 items-center text-sm text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-50';
  const headingClass = 'text-xs font-semibold text-neutral-200';

  const columns: Array<{
    heading: string;
    links: Array<{ href: string; label: string; external?: boolean; ariaLabel?: string }>;
  }> = [
    {
      heading: brand,
      links: [
        { href: `/${locale}/demo`, label: 'Demo' },
        { href: `/${locale}/sign-in`, label: tCommon('signIn') },
      ],
    },
    {
      heading: tHelp('indexTitle'),
      links: [
        { href: `/${locale}/help`, label: tHelp('indexTitle') },
        ...(instance.supportEmail
          ? [
              {
                href: `mailto:${instance.supportEmail}`,
                label: instance.supportEmail,
                external: true,
                ariaLabel: instance.supportEmail,
              },
            ]
          : []),
      ],
    },
    {
      heading: tPublic('footer.terms'),
      links: [
        {
          href: instance.legalTermsUrl ?? `/${locale}/terms`,
          label: tPublic('footer.terms'),
          external: Boolean(instance.legalTermsUrl),
        },
        {
          href: instance.legalPrivacyUrl ?? `/${locale}/privacy`,
          label: tPublic('footer.privacy'),
          external: Boolean(instance.legalPrivacyUrl),
        },
      ],
    },
  ];

  return (
    <footer className={`mx-auto ${maxWidthClass} px-6 pb-12 pt-10 md:px-12`}>
      <div className="grid grid-cols-2 gap-x-6 gap-y-10 border-t border-white/[0.06] pt-10 md:grid-cols-[1.6fr_repeat(3,minmax(0,1fr))] md:gap-8">
        <div className="col-span-2 max-w-[320px] md:col-span-1">
          <BrandLockup
            href={`/${locale}`}
            label={brand}
            logoUrl={instance.logoUrl}
            variant="footer"
          />
          <p className="mt-3 text-sm leading-relaxed text-neutral-300">
            {tMeta('description', { brand })}
          </p>
        </div>

        {columns.map((col) => (
          <nav key={col.heading} aria-label={col.heading}>
            <h2 className={headingClass}>{col.heading}</h2>
            <ul className="mt-2 flex flex-col">
              {col.links.map((l) =>
                l.external ? (
                  <li key={l.href}>
                    <a href={l.href} aria-label={l.ariaLabel} className={linkClass}>
                      {l.label}
                    </a>
                  </li>
                ) : (
                  <li key={l.href}>
                    <Link href={l.href} className={linkClass}>
                      {l.label}
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </nav>
        ))}
      </div>

      <div className="mt-10 flex flex-col gap-2 border-t border-white/[0.06] pt-6 text-xs text-neutral-400 sm:flex-row sm:items-center sm:justify-between">
        <span>© {new Date().getFullYear()} {instance.companyName || brand}</span>
      </div>
    </footer>
  );
}
