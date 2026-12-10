import Link from 'next/link';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';
import { marketingPageHref } from '@/lib/marketing/share';

export function ListingPostCta({
  locale,
  listingId,
  label,
  disabled,
}: {
  locale: string;
  listingId: string;
  label: string;
  disabled?: boolean;
}) {
  if (disabled) {
    return (
      <span className="inline-flex min-h-10 cursor-not-allowed items-center rounded-lg border border-white/[0.08] bg-surface-elevated px-4 py-2 text-sm font-medium text-neutral-500">
        {label}
      </span>
    );
  }
  const href = marketingPageHref(locale, {
    listingId,
    template: 'just_listed',
  });
  return (
    <Link
      href={href}
      className={`${APP_BTN_SECONDARY} border-sand-200/35 bg-sand-200/[0.08] text-sand-100 hover:border-sand-200/50 hover:bg-sand-200/15`}
    >
      {label}
    </Link>
  );
}
