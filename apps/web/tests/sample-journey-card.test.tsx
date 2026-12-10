// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: React.ComponentProps<'a'>) => <a href={href} {...rest}>{children}</a>,
}));

import { SampleJourneyCard } from '../src/app/[locale]/app/_components/sample-journey-card';

afterEach(cleanup);

describe('SampleJourneyCard', () => {
  it('offers an interactive sample without displacing real-property creation', () => {
    const { container } = render(<SampleJourneyCard
      sample={{
        id: 'sample-1', slug: 'sample', isSample: true, title: 'Sample property · Austin',
        address: 'South Congress, Austin', priceCents: '12500000', currency: 'USD',
        coverUrl: '/samples/cover.jpg', videoUrl: '/samples/video.mp4',
        photos: [],
        detailHref: '/en/app/listings/sample-1', videoHref: '/en/app/listings/sample-1?tab=video',
      }}
      labels={{ badge: 'Interactive sample', title: 'See what Realtor creates', body: 'Explore a finished property and video.', watch: 'Watch sample video', create: 'Create real property' }}
      createHref="/en/app/listings/new"
    />);

    expect(screen.getByText('Interactive sample')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Watch sample video' }).getAttribute('href')).toBe('/en/app/listings/sample-1?tab=video');
    expect(screen.getByRole('link', { name: 'Create real property' }).getAttribute('href')).toBe('/en/app/listings/new');
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/samples/cover.jpg');
  });
});
