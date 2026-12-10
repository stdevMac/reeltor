import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';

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
      className={
        compact
          ? 'group inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] transition active:scale-[0.98] hover:bg-sand-100'
          : 'group inline-flex items-center gap-2 rounded-full bg-sand-200 px-6 py-3 text-[15px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_30px_-10px_rgba(214,176,98,0.35)] transition active:scale-[0.98] hover:bg-sand-100'
      }
    >
      {children}
      <ArrowRight
        weight="bold"
        className="h-4 w-4 transition group-hover:translate-x-0.5"
      />
    </Link>
  );
}
