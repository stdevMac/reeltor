// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ListingPostCta } from '../src/app/[locale]/app/listings/[id]/_components/listing-post-cta';

afterEach(() => cleanup());

describe('Marketing tab entry links', () => {
  it('listing CTA deep-links to marketing with listing + template', () => {
    render(
      <ListingPostCta
        locale="es-AR"
        listingId="22222222-2222-4222-8222-222222222222"
        label="Crear post"
      />,
    );
    const link = screen.getByRole('link', { name: 'Crear post' });
    expect(link.getAttribute('href')).toBe(
      '/es-AR/app/marketing?listing=22222222-2222-4222-8222-222222222222&template=just_listed',
    );
  });

  it('disabled listing CTA is not a link', () => {
    render(
      <ListingPostCta
        locale="en"
        listingId="22222222-2222-4222-8222-222222222222"
        label="Create post"
        disabled
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});
