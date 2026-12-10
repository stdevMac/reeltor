'use client';

import {
  Buildings,
  CalendarBlank,
  CalendarCheck,
  ChartLineUp,
  ChatsCircle,
  FilmSlate,
  Gear,
  HouseLine,
  Megaphone,
  SquaresFour,
  Users,
  UsersThree,
  WhatsappLogo,
  type Icon,
} from '@phosphor-icons/react';
import { Link, usePathname } from '@/i18n/navigation';
import { isNavItemActive } from './nav-active';

export type SidebarIconKey =
  | 'home'
  | 'listings'
  | 'inbox'
  | 'leads'
  | 'reports'
  | 'whatsapp'
  | 'videos'
  | 'marketing'
  | 'agenda'
  | 'availability'
  | 'team'
  | 'companyListings'
  | 'settings';

export interface SidebarItem {
  id: string;
  /** Path WITHOUT locale prefix, e.g. "/app/listings". */
  href: string;
  label: string;
  icon: SidebarIconKey;
  badge?: string;
  /**
   * Accessible name for the badge. The visual badge is a bare number, which a
   * screen reader would read as "Inbox 7". When set, the number is hidden from
   * the a11y tree and this string is announced instead, in BOTH the expanded
   * pill and the collapsed dot. Items without it (the Settings "incomplete"
   * badge) keep announcing their literal badge text, unchanged.
   */
  badgeAria?: string;
  /**
   * Match the active state on an exact path only (no descendant matching).
   * Needed for the dashboard root ("/app") which is a prefix of every other
   * item and would otherwise always highlight.
   */
  exact?: boolean;
}

const ICONS: Record<SidebarIconKey, Icon> = {
  home: SquaresFour,
  listings: HouseLine,
  inbox: ChatsCircle,
  leads: Users,
  reports: ChartLineUp,
  whatsapp: WhatsappLogo,
  videos: FilmSlate,
  marketing: Megaphone,
  agenda: CalendarBlank,
  availability: CalendarCheck,
  team: UsersThree,
  companyListings: Buildings,
  settings: Gear,
};

/**
 * Client-side nav-item renderer.
 *
 * Owns:
 *   - active-link highlighting via next-intl `usePathname()` (returns the
 *     pathname WITHOUT the locale prefix, e.g. "/app/listings")
 *   - icon lookup (icons are client components — can't be passed across
 *     the RSC boundary from the server sidebar)
 *
 * Does NOT own:
 *   - copy: labels are translated server-side and arrive via props
 *   - layout: width/visibility transitions live in the parent <aside>
 */
export function SidebarNavItems({ items }: { items: SidebarItem[] }) {
  const pathname = usePathname() ?? '';
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((item) => {
        const active = isNavItemActive(pathname, item.href, item.exact);
        const Icon = ICONS[item.icon];
        return (
          <li key={item.id}>
            <Link
              href={item.href}
              aria-current={active ? 'page' : undefined}
              data-testid={`sidebar-item-${item.id}`}
              data-active={active ? 'true' : 'false'}
              className={
                // Expanded: label row with left padding for the active rail.
                // Collapsed (lg+): center the icon in a square hit-target so the
                // rail doesn't look left-padded for labels that are hidden.
                'group relative flex min-h-8 items-center gap-3 rounded-xl px-3 py-1.5 text-[13.5px] font-medium tracking-[-0.005em] transition active:scale-[0.985] lg:gap-3 lg:group-data-[collapsed=true]/sidebar:justify-center lg:group-data-[collapsed=true]/sidebar:gap-0 lg:group-data-[collapsed=true]/sidebar:px-0 lg:group-data-[collapsed=true]/sidebar:py-2.5 ' +
                (active
                  ? 'bg-sand-300/[0.10] text-sand-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] lg:group-data-[collapsed=true]/sidebar:bg-sand-300/[0.14]'
                  : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-100')
              }
            >
              {active && (
                <span
                  data-active-indicator
                  aria-hidden="true"
                  className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-sand-200 lg:group-data-[collapsed=true]/sidebar:hidden"
                />
              )}
              <span className="relative flex h-[22px] w-[22px] shrink-0 items-center justify-center">
                <Icon
                  aria-hidden="true"
                  weight={active ? 'fill' : 'regular'}
                  size={19}
                  className={active ? 'text-sand-200' : 'text-neutral-400 transition group-hover:text-neutral-200'}
                />
                {item.badge && (
                  // When labels are hidden (viewport <lg OR manually collapsed),
                  // surface a small dot so the badge still reaches the user.
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 -top-0.5 inline-block h-2 w-2 rounded-full border border-canvas bg-sand-200 max-lg:block lg:hidden lg:group-data-[collapsed=true]/sidebar:!block"
                  />
                )}
              </span>
              <span className="hidden flex-1 lg:inline lg:group-data-[collapsed=true]/sidebar:hidden">
                {item.label}
              </span>
              {item.badgeAria && (
                // Announced in every rail state, including collapsed, where the
                // visual badge is only a dot.
                <span className="sr-only">{item.badgeAria}</span>
              )}
              {item.badge && (
                <span
                  aria-hidden={item.badgeAria ? 'true' : undefined}
                  className="hidden rounded-full bg-sand-200 px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-neutral-950 lg:inline lg:group-data-[collapsed=true]/sidebar:hidden"
                >
                  {item.badge}
                </span>
              )}
              {/* When the rail is icon-only (either by viewport <lg, or
                  manually collapsed at lg+), expose the label as a hover
                  tooltip so it's still reachable. */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-white/[0.08] bg-canvas px-2.5 py-1 text-[12px] font-medium text-neutral-100 opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 max-lg:block lg:hidden lg:group-data-[collapsed=true]/sidebar:!block"
              >
                {item.label}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
