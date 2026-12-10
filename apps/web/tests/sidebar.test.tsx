// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

let mockPathname = '/app/listings';

vi.mock('@/i18n/navigation', () => ({
  usePathname: () => mockPathname,
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import {
  SidebarNavItems,
  type SidebarItem,
} from '../src/app/[locale]/app/_components/sidebar-nav-items';

afterEach(() => {
  cleanup();
  mockPathname = '/app/listings';
});

const items: SidebarItem[] = [
  { id: 'listings', href: '/app/listings', label: 'Listings', icon: 'listings' },
  { id: 'inbox', href: '/app/inbox', label: 'Inbox', icon: 'inbox' },
  { id: 'leads', href: '/app/leads', label: 'Leads', icon: 'leads' },
  { id: 'whatsapp', href: '/app/whatsapp', label: 'WhatsApp', icon: 'whatsapp' },
];

describe('Sidebar (responsive shell)', () => {
  it('renders one nav link per item with its label and icon', () => {
    render(<SidebarNavItems items={items} />);
    for (const it of items) {
      const link = document.querySelector(`[data-testid="sidebar-item-${it.id}"]`);
      expect(link, `link for ${it.id}`).not.toBeNull();
      expect(link?.textContent).toContain(it.label);
      // Each item must render an svg (icon) — phosphor renders <svg>.
      expect(link?.querySelector('svg'), `icon for ${it.id}`).not.toBeNull();
    }
  });

  it('marks the matching item as active when the pathname is exactly its href', () => {
    mockPathname = '/app/listings';
    render(<SidebarNavItems items={items} />);
    const active = document.querySelector('[data-testid="sidebar-item-listings"]');
    const inactive = document.querySelector('[data-testid="sidebar-item-inbox"]');
    expect(active?.getAttribute('data-active')).toBe('true');
    expect(active?.getAttribute('aria-current')).toBe('page');
    expect(active?.className).toContain('bg-surface-elevated');
    expect(active?.querySelector('[data-active-indicator]')).toBeNull();
    expect(inactive?.getAttribute('data-active')).toBe('false');
    expect(inactive?.getAttribute('aria-current')).toBeNull();
  });

  it('marks an item as active when on a nested route (e.g. /app/listings/123)', () => {
    mockPathname = '/app/listings/abc-123/edit';
    render(<SidebarNavItems items={items} />);
    const active = document.querySelector('[data-testid="sidebar-item-listings"]');
    expect(active?.getAttribute('data-active')).toBe('true');
  });

  it('does NOT dual-highlight Listings when on /app/listings/company', () => {
    mockPathname = '/app/listings/company';
    const withCompany: SidebarItem[] = [
      ...items,
      {
        id: 'company-listings',
        href: '/app/listings/company',
        label: 'Company listings',
        icon: 'companyListings',
      },
    ];
    render(<SidebarNavItems items={withCompany} />);
    const listings = document.querySelector(
      '[data-testid="sidebar-item-listings"]',
    );
    const company = document.querySelector(
      '[data-testid="sidebar-item-company-listings"]',
    );
    expect(listings?.getAttribute('data-active')).toBe('false');
    expect(listings?.getAttribute('aria-current')).toBeNull();
    expect(company?.getAttribute('data-active')).toBe('true');
    expect(company?.getAttribute('aria-current')).toBe('page');
  });

  it('does NOT dual-highlight Listings on a company listing detail path', () => {
    mockPathname = '/app/listings/company/listing-9';
    const withCompany: SidebarItem[] = [
      ...items,
      {
        id: 'company-listings',
        href: '/app/listings/company',
        label: 'Company listings',
        icon: 'companyListings',
      },
    ];
    render(<SidebarNavItems items={withCompany} />);
    expect(
      document
        .querySelector('[data-testid="sidebar-item-listings"]')
        ?.getAttribute('data-active'),
    ).toBe('false');
    expect(
      document
        .querySelector('[data-testid="sidebar-item-company-listings"]')
        ?.getAttribute('aria-current'),
    ).toBe('page');
  });

  it('does NOT cross-match prefixes (e.g. /app/inboxstuff must not activate /app/inbox)', () => {
    mockPathname = '/app/inboxstuff';
    render(<SidebarNavItems items={items} />);
    const item = document.querySelector('[data-testid="sidebar-item-inbox"]');
    expect(item?.getAttribute('data-active')).toBe('false');
  });

  it('icon-only mode at <lg: label is hidden via lg:inline class', () => {
    // We can't toggle the viewport in vitest+happy-dom without jsdom-resize,
    // but the responsive contract is encoded in class names: every label span
    // is rendered with `hidden ... lg:inline`. Asserting the class confirms
    // the icon-only-rail behaviour at <lg breakpoints.
    render(<SidebarNavItems items={items} />);
    const link = document.querySelector('[data-testid="sidebar-item-listings"]');
    const labelSpan = link?.querySelector('span.hidden');
    expect(labelSpan, 'label span must use `hidden ... lg:inline`').not.toBeNull();
    expect(labelSpan?.className).toMatch(/lg:inline/);
  });

  it('full-label mode at lg+: every item carries the lg:inline label class so it appears at >=1024px', () => {
    render(<SidebarNavItems items={items} />);
    for (const it of items) {
      const link = document.querySelector(`[data-testid="sidebar-item-${it.id}"]`);
      // The label text appears inside the lg:inline span.
      const labelSpan = Array.from(link?.querySelectorAll('span') ?? [])
        .find((s) => s.textContent === it.label);
      expect(labelSpan, `lg:inline label span for ${it.id}`).toBeTruthy();
      expect(labelSpan?.className).toMatch(/lg:inline/);
    }
  });

  it('renders a badge only when supplied', () => {
    const withBadge: SidebarItem[] = [
      { id: 'settings', href: '/app/settings', label: 'Settings', icon: 'settings', badge: 'Incomplete' },
      { id: 'team', href: '/app/team', label: 'Team', icon: 'team' },
    ];
    render(<SidebarNavItems items={withBadge} />);
    const settings = document.querySelector('[data-testid="sidebar-item-settings"]');
    const team = document.querySelector('[data-testid="sidebar-item-team"]');
    expect(settings?.textContent).toContain('Incomplete');
    expect(team?.textContent).not.toContain('Incomplete');
  });

  it('centers icon-only targets when the rail is manually collapsed at lg+', () => {
    render(<SidebarNavItems items={items} />);
    const link = document.querySelector('[data-testid="sidebar-item-listings"]');
    expect(link?.className).toMatch(/group-data-\[collapsed=true\]\/sidebar:justify-center/);
    expect(link?.className).toMatch(/group-data-\[collapsed=true\]\/sidebar:px-0/);
  });
});
