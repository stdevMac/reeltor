'use client';

import {
  SquaresFour,
  Buildings,
  ChatCircleDots,
  Users,
  type Icon,
} from '@phosphor-icons/react';
import { Link, usePathname } from '@/i18n/navigation';
import { isNavItemActive } from './nav-active';

const ICON_MAP = {
  home: SquaresFour,
  listings: Buildings,
  inbox: ChatCircleDots,
  leads: Users,
} as const;

export type MobileTabId = keyof typeof ICON_MAP;

export interface MobileTabItem {
  id: MobileTabId;
  /** Path WITHOUT locale prefix, e.g. "/app/listings". */
  href: string;
  label: string;
  exact?: boolean;
}

export function MobileTabItems({ items }: { items: MobileTabItem[] }) {
  const pathname = usePathname() ?? '';

  return (
    <>
      {items.map((item) => {
        const Icon: Icon = ICON_MAP[item.id];
        const active = isNavItemActive(pathname, item.href, item.exact);
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            data-testid={`mobile-tab-${item.id}`}
            data-active={active ? 'true' : 'false'}
            className={
              'flex flex-1 flex-col items-center justify-center gap-1 transition-colors duration-150 ease-out ' +
              (active
                ? 'text-sand-200'
                : 'text-neutral-400 active:text-sand-100 hover:text-neutral-100')
            }
          >
            <Icon
              size={20}
              weight={active ? 'fill' : 'regular'}
              aria-hidden="true"
            />
            <span className="text-[11px] font-medium leading-none">
              {item.label}
            </span>
          </Link>
        );
      })}
    </>
  );
}
