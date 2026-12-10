import Link from 'next/link';
import { helpHref, type HelpSlug } from '@/content/help';

/**
 * Inline "how this works" link into the help centre, rendered next to the
 * control that raises the question. Server component: no client JS.
 *
 * `label` arrives already translated (help.learnMore) because the app tree
 * passes translations down as props rather than calling useTranslations in
 * leaf components.
 */
export function HelpLink({
  locale,
  slug,
  label,
  className = '',
}: {
  locale: string;
  slug: HelpSlug;
  label: string;
  className?: string;
}) {
  return (
    <Link
      href={helpHref(locale, slug)}
      data-help-slug={slug}
      className={
        'inline-flex min-h-8 items-center whitespace-nowrap font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 underline decoration-white/15 underline-offset-[5px] transition hover:text-neutral-100 hover:decoration-sand-300/50 ' +
        className
      }
    >
      {label}
    </Link>
  );
}
