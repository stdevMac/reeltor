// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  StorefrontListingsGrid,
  type StorefrontGridLabels,
  type StorefrontListingCardItem,
} from './storefront-listings-grid';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const labels: StorefrontGridLabels = {
  bedsField: 'Beds',
  bathsField: 'Baths',
  areaField: 'Area',
  operationAll: 'All',
  operationSale: 'For sale',
  operationRent: 'For rent',
  operationTemporary: 'Temporary',
  bedsAny: 'Any beds',
  beds1Plus: '1+ beds',
  beds2Plus: '2+ beds',
  beds3Plus: '3+ beds',
  sortFeatured: 'Featured',
  sortPriceAsc: 'Price: low to high',
  sortPriceDesc: 'Price: high to low',
  noMatchingListings: 'No properties match these filters.',
  resetFilters: 'Reset filters',
  showingCount: '{shown} of {total}',
};

function makeItem(
  over: Partial<StorefrontListingCardItem> & { id: string; title: string },
): StorefrontListingCardItem {
  return {
    href: `/en/p/${over.id}`,
    status: 'active',
    statusLabel: 'Active',
    operationType: 'sale',
    beds: 2,
    baths: 1,
    areaFormatted: '80 m²',
    priceCents: 100_000_00,
    currency: 'USD',
    priceFormatted: 'USD 100,000',
    thumbUrl: null,
    photoCount: 0,
    ...over,
  };
}

afterEach(() => {
  cleanup();
});

describe('StorefrontListingsGrid', () => {
  it('hides filter pills when fewer than 2 listings exist', () => {
    render(
      <StorefrontListingsGrid
        listings={[makeItem({ id: '1', title: 'Single Loft' })]}
        labels={labels}
      />,
    );
    expect(screen.queryByTestId('storefront-filters')).toBeNull();
    expect(screen.getByText('Single Loft')).toBeTruthy();
  });

  it('filters by operation and beds, sorts by price, and resets empty filter states', () => {
    const items: StorefrontListingCardItem[] = [
      makeItem({
        id: 'sale-1',
        title: 'Studio Sale',
        operationType: 'sale',
        beds: 1,
        priceCents: 200_000_00,
        priceFormatted: 'USD 200,000',
      }),
      makeItem({
        id: 'rent-3',
        title: 'Family Rental',
        operationType: 'rent',
        beds: 3,
        priceCents: 3_000_00,
        priceFormatted: 'USD 3,000',
      }),
      makeItem({
        id: 'sale-2',
        title: 'Penthouse Sale',
        operationType: 'sale',
        beds: 2,
        priceCents: 500_000_00,
        priceFormatted: 'USD 500,000',
      }),
    ];

    render(<StorefrontListingsGrid listings={items} labels={labels} />);
    expect(screen.getByTestId('storefront-filters')).toBeTruthy();

    // Filter to For sale -> 2 cards
    fireEvent.click(screen.getByRole('button', { name: 'For sale' }));
    expect(screen.getAllByTestId('storefront-listing-card')).toHaveLength(2);
    expect(screen.queryByText('Family Rental')).toBeNull();

    // Sort high to low -> Penthouse Sale comes before Studio Sale
    fireEvent.click(screen.getByRole('button', { name: 'Price: high to low' }));
    const cards = screen.getAllByTestId('storefront-listing-card');
    expect(cards[0]?.textContent).toContain('Penthouse Sale');
    expect(cards[1]?.textContent).toContain('Studio Sale');

    // Filter to 3+ beds while still on For sale -> 0 matches -> reset works
    fireEvent.click(screen.getByRole('button', { name: '3+ beds' }));
    expect(screen.getByTestId('storefront-empty-filtered')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset filters' })[0]!);
    expect(screen.getAllByTestId('storefront-listing-card')).toHaveLength(3);
  });

  it('omits operation pills when all listings share one operation type', () => {
    render(
      <StorefrontListingsGrid
        listings={[
          makeItem({ id: '1', title: 'Loft A', operationType: 'sale' }),
          makeItem({ id: '2', title: 'Loft B', operationType: 'sale' }),
        ]}
        labels={labels}
      />,
    );
    expect(screen.getByTestId('storefront-filters')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'For sale' })).toBeNull();
    expect(screen.getByRole('button', { name: '2+ beds' })).toBeTruthy();
  });

  it('sorts by price within each currency instead of comparing ARS with USD', () => {
    render(
      <StorefrontListingsGrid
        listings={[
          makeItem({ id: '1', title: 'USD cheap', priceCents: 90_000_00 }),
          makeItem({ id: '2', title: 'ARS rent', currency: 'ARS', priceCents: 900_000_00 }),
          makeItem({ id: '3', title: 'USD dear', priceCents: 950_000_00 }),
        ]}
        labels={labels}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Price: high to low' }));
    expect(
      screen
        .getAllByTestId('storefront-listing-card')
        .map((c) => /USD cheap|ARS rent|USD dear/.exec(c.textContent ?? '')?.[0]),
    ).toEqual(['USD dear', 'USD cheap', 'ARS rent']);
  });
});
