'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ITEMS = [
  { seg: '', labelKey: 'overview' as const },
  { seg: 'users', labelKey: 'users' as const },
  { seg: 'ops', labelKey: 'ops' as const },
  { seg: 'funnel', labelKey: 'funnel' as const },
  { seg: 'attribution', labelKey: 'attribution' as const },
  { seg: 'audit', labelKey: 'audit' as const },
];

export function AdminNav({
  locale,
  labels,
}: {
  locale: string;
  labels: {
    overview: string;
    users: string;
    ops: string;
    funnel: string;
    attribution: string;
    audit: string;
    backToApp: string;
  };
}) {
  const pathname = usePathname() ?? '';
  const base = `/${locale}/app/admin`;
  return (
    <div className="mb-8 space-y-4">
      <Link
        href={`/${locale}/app`}
        className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-200"
      >
        ← {labels.backToApp}
      </Link>
      <nav className="flex gap-1 overflow-x-auto border-b border-white/[0.06] pb-px">
        {ITEMS.map((it) => {
          const href = it.seg ? `${base}/${it.seg}` : base;
          const active = it.seg
            ? pathname.startsWith(href)
            : pathname === base || pathname === `${base}/`;
          return (
            <Link
              key={it.seg || 'overview'}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={`shrink-0 rounded-t-md px-3 py-2 text-[12px] font-medium transition ${
                active
                  ? 'bg-white/[0.06] text-neutral-50'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              {labels[it.labelKey]}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
