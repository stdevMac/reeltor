import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';

export function PrimaryCta({
  href,
  children,
  compact = false,
}: {
  href: string;
  children: string;
  compact?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`group ${APP_BTN_PRIMARY} ${compact ? 'px-4 py-2 text-sm' : 'min-h-11 px-6 py-3 text-base'}`}
    >
      {children}
      <ArrowRight
        weight="bold"
        className="h-4 w-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5"
      />
    </Link>
  );
}
