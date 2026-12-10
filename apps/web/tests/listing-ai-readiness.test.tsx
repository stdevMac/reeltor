import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListingAiReadiness } from '../src/app/[locale]/app/listings/[id]/_components/listing-ai-readiness';

const labels = {
  draftTitle: 'AI cannot answer about this listing yet',
  draftBody: 'Status is Draft.',
  draftCta: 'Set status to Active',
  otherTitle: 'This listing is not Active',
  otherBody: 'Only Active inventory is answered.',
  otherCta: 'Edit status in Details',
};

describe('ListingAiReadiness', () => {
  it('renders nothing when status is active', () => {
    const html = renderToStaticMarkup(
      <ListingAiReadiness
        status="active"
        detailsHref="/en/app/listings/1?tab=details"
        labels={labels}
      />,
    );
    expect(html).toBe('');
  });

  it('warns on draft', () => {
    const html = renderToStaticMarkup(
      <ListingAiReadiness
        status="draft"
        detailsHref="/en/app/listings/1?tab=details"
        labels={labels}
      />,
    );
    expect(html).toContain('data-status="draft"');
    expect(html).toContain('AI cannot answer about this listing yet');
    expect(html).toContain('Set status to Active');
  });

  it('warns on sold/rented/held with the other copy', () => {
    const html = renderToStaticMarkup(
      <ListingAiReadiness
        status="sold"
        detailsHref="/en/app/listings/1?tab=details"
        labels={labels}
      />,
    );
    expect(html).toContain('data-status="sold"');
    expect(html).toContain('This listing is not Active');
  });
});
