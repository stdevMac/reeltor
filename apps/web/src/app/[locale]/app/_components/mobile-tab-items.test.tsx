// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockPathname = '/app/inbox';

vi.mock('@/i18n/navigation', () => ({
  Link: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  usePathname: () => mockPathname,
}));

import { MobileTabItems } from './mobile-tab-items';

afterEach(() => {
  cleanup();
  mockPathname = '/app/inbox';
});

const primaryTabs = [
  { id: 'home' as const, href: '/app', label: 'Home', exact: true },
  { id: 'listings' as const, href: '/app/listings', label: 'Listings' },
  { id: 'inbox' as const, href: '/app/inbox', label: 'Inbox' },
  { id: 'leads' as const, href: '/app/leads', label: 'Leads' },
];

describe('MobileTabItems', () => {
  it('marks the active tab with aria-current', () => {
    mockPathname = '/app/inbox';
    render(<MobileTabItems items={primaryTabs} />);

    expect(
      screen.getByTestId('mobile-tab-inbox').getAttribute('aria-current'),
    ).toBe('page');
    expect(
      screen.getByTestId('mobile-tab-home').getAttribute('aria-current'),
    ).toBeNull();
  });

  it('does not mark Listings current on /app/listings/company', () => {
    mockPathname = '/app/listings/company';
    render(<MobileTabItems items={primaryTabs} />);
    expect(
      screen.getByTestId('mobile-tab-listings').getAttribute('aria-current'),
    ).toBeNull();
    expect(
      screen.getByTestId('mobile-tab-listings').getAttribute('data-active'),
    ).toBe('false');
  });

  it('still marks Listings current on personal listing detail routes', () => {
    mockPathname = '/app/listings/abc-123';
    render(<MobileTabItems items={primaryTabs} />);
    expect(
      screen.getByTestId('mobile-tab-listings').getAttribute('aria-current'),
    ).toBe('page');
  });
});
