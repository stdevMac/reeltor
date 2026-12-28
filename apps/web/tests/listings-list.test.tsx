// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import {
  ListingsList,
  type ListingsListRow,
} from '../src/app/[locale]/app/listings/_components/listings-list';

afterEach(cleanup);

const labels = {
  statusAll: 'All',
  searchPlaceholder: 'Search listings',
  searchLabel: 'Search listings',
  filterEmpty: 'No listings',
  filterClear: 'Clear filters',
  sortLabel: 'Sort',
  sortNewest: 'Newest',
  sortPriceAsc: 'Price asc',
  sortPriceDesc: 'Price desc',
  statuses: {
    draft: 'Draft',
    active: 'Active',
    pending: 'Pending',
    sold: 'Sold',
    rented: 'Rented',
    held: 'Held',
  },
  sampleBadge: 'Sample',
  samplePreview: 'Interactive sample',
  filterLabel: 'Filter by status',
  statusLabel: 'Status',
  videoReady: 'Ready',
  videoGenerating: 'Generating',
  videoFailed: 'Failed',
  copyLink: 'Copy link',
  copied: 'Copied',
  postCta: 'Create post',
  needsVideo: 'Needs video',
  filterToggle: 'Filters',
  showingCount: 'Showing __SHOWN__ of __TOTAL__',
};

const row: ListingsListRow = {
  id: 'listing-1',
  slug: 'palermo',
  title: null,
  status: 'active',
  addressFull: 'Palermo, Buenos Aires',
  addressPublicPart: 'Palermo, Buenos Aires',
  priceCents: 12000000,
  currency: 'USD',
  createdAt: '2026-07-01T00:00:00.000Z',
  isSample: true,
  thumbnailUrl: 'https://example.com/cover.jpg',
  video: null,
  publicUrl: null,
};

const realRow: ListingsListRow = {
  ...row,
  id: 'listing-2',
  isSample: false,
};

describe('ListingsList live QA regressions', () => {
  it('collapses secondary controls until the user asks for filters', () => {
    render(
      <ListingsList rows={[realRow]} locale="en" labels={labels} hrefPrefix="/en/app/listings" />,
    );
    expect(screen.queryByRole('button', { name: labels.needsVideo })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: labels.filterToggle }));
    expect(screen.getByRole('button', { name: labels.needsVideo })).toBeTruthy();
  });

  it('falls back to the no-photo placeholder when a thumbnail fails to load', () => {
    render(
      <ListingsList
        rows={[realRow]}
        locale="es-AR"
        labels={labels}
        hrefPrefix="/es-AR/app/listings"
      />,
    );

    const img = screen.getByTestId('listing-thumbnail-image');
    fireEvent.error(img);

    expect(screen.queryByTestId('listing-thumbnail-image')).toBeNull();
    expect(screen.getByTestId('listing-thumbnail-placeholder')).toBeTruthy();
  });

  it('renders the verified sample cover and interactive-preview semantics', () => {
    render(
      <ListingsList
        rows={[row]}
        locale="es-AR"
        labels={labels}
        hrefPrefix="/es-AR/app/listings"
      />,
    );

    expect(screen.getByTestId('listing-thumbnail-image').getAttribute('src')).toBe(row.thumbnailUrl);
    expect(screen.getByText(labels.samplePreview)).toBeTruthy();
    expect(screen.queryByText(labels.needsVideo)).toBeNull();
  });

  it('does not offer Marketing creation for sample listings', () => {
    render(
      <ListingsList
        rows={[row]}
        locale="es-AR"
        labels={labels}
        hrefPrefix="/es-AR/app/listings"
      />,
    );

    expect(screen.queryByRole('link', { name: labels.postCta })).toBeNull();
  });

  it('treats only real inventory as missing a video', () => {
    const realMissingVideo = {
      ...realRow,
      addressFull: 'Recoleta, Buenos Aires',
      addressPublicPart: 'Recoleta, Buenos Aires',
    };
    render(
      <ListingsList rows={[row, realMissingVideo]} locale="en" labels={labels} hrefPrefix="/en/app/listings" />,
    );

    fireEvent.click(screen.getByRole('button', { name: labels.filterToggle }));
    fireEvent.click(screen.getByRole('button', { name: labels.needsVideo }));

    expect(screen.queryByText('Palermo, Buenos Aires')).toBeNull();
    expect(screen.getByText('Recoleta, Buenos Aires')).toBeTruthy();
  });

  it('row post CTA preselects Marketing without autogen=1 for real listings', () => {
    render(
      <ListingsList
        rows={[realRow]}
        locale="es-AR"
        labels={labels}
        hrefPrefix="/es-AR/app/listings"
      />,
    );

    const link = screen.getByRole('link', { name: labels.postCta });
    expect(link.getAttribute('href')).toBe(
      '/es-AR/app/marketing?listing=listing-2&template=just_listed',
    );
    expect(link.getAttribute('href')).not.toContain('autogen=1');
  });
});
