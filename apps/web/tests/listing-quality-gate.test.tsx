import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListingQualityGate } from '../src/app/[locale]/app/listings/[id]/_components/listing-quality-gate';

const labels = {
  title: 'Thin listing knowledge',
  body: 'Fill fields.',
  missingPrice: 'Price is missing',
  missingBeds: 'Bedrooms are missing',
  cta: 'Complete details',
};

describe('ListingQualityGate', () => {
  it('renders nothing when status is not active', () => {
    const html = renderToStaticMarkup(
      <ListingQualityGate
        priceCents={null}
        beds={null}
        propertyType="house"
      status="draft"
        detailsHref="/x"
        labels={labels}
      />,
    );
    expect(html).toBe('');
  });

  it('renders nothing when price and beds are present', () => {
    const html = renderToStaticMarkup(
      <ListingQualityGate
        priceCents={100_00}
        beds={2}
        propertyType="house"
        status="active"
        detailsHref="/x"
        labels={labels}
      />,
    );
    expect(html).toBe('');
  });

  it('lists missing fields for active thin listings', () => {
    const html = renderToStaticMarkup(
      <ListingQualityGate
        priceCents={null}
        beds={null}
        propertyType="house"
        status="active"
        detailsHref="/x"
        labels={labels}
      />,
    );
    expect(html).toContain('data-testid="listing-quality-gate"');
    expect(html).toContain('Price is missing');
    expect(html).toContain('Bedrooms are missing');
  });

  it('asks for no bedrooms on land', () => {
    const html = renderToStaticMarkup(
      <ListingQualityGate
        priceCents={100}
        beds={null}
        propertyType="land"
        status="active"
        detailsHref="/x"
        labels={labels}
      />,
    );
    expect(html).toBe('');
  });
});
