import Link from 'next/link';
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
      <span className="inline-flex cursor-not-allowed items-center rounded-full border border-white/10 px-4 py-2 text-[13px] text-neutral-500">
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
      className="inline-flex items-center rounded-full border border-sand-200/40 bg-sand-200/10 px-4 py-2 text-[13px] font-medium text-sand-100 transition hover:bg-sand-200/20"
    >
      {label}
    </Link>
  );
}
