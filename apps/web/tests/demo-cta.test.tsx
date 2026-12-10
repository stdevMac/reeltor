// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { DemoCta } from '@/components/public/demo-cta';

afterEach(cleanup);

const base = {
  rotatingMessages: ['Live demo — chat with the AI like a buyer.'],
  getYourOwnLabel: 'Get your own',
  getYourOwnHref: '/en/sign-up?intent=golive&via=demo-web',
  tryWhatsAppLabel: 'Try it on WhatsApp',
  tryWhatsAppHref: 'https://wa.me/15551234567?text=hi' as string | null,
  bookDemoLabel: 'Book a demo',
  bookDemoHref: null as string | null,
  listingHrefBase: '/en/demo',
};

describe('DemoCta', () => {
  it('renders the first rotating message and the get-your-own link to the golive funnel', () => {
    const { getByText } = render(<DemoCta {...base} />);
    expect(getByText('Live demo — chat with the AI like a buyer.')).toBeTruthy();
    expect(getByText('Get your own').closest('a')?.getAttribute('href')).toContain(
      'intent=golive&via=demo-web',
    );
  });

  it('pins the WhatsApp action when a demo number is configured', () => {
    const { getByText } = render(<DemoCta {...base} />);
    expect(getByText('Try it on WhatsApp').closest('a')?.getAttribute('href')).toBe(
      'https://wa.me/15551234567?text=hi',
    );
  });

  it('omits the WhatsApp action when no demo number is set', () => {
    const { queryByText } = render(<DemoCta {...base} tryWhatsAppHref={null} />);
    expect(queryByText('Try it on WhatsApp')).toBeNull();
  });

  it('hides the book-demo CTA when no booking url is configured', () => {
    const { queryByText } = render(<DemoCta {...base} bookDemoHref={null} />);
    expect(queryByText('Book a demo')).toBeNull();
  });

  it('shows the book-demo CTA when a booking url is configured', () => {
    const { getByText } = render(<DemoCta {...base} bookDemoHref="https://cal.com/reeltor" />);
    expect(getByText('Book a demo').closest('a')?.getAttribute('href')).toBe(
      'https://cal.com/reeltor',
    );
  });

  it('uses a wrapping flex column on small screens so actions stay reachable', () => {
    const { getByTestId } = render(<DemoCta {...base} />);
    const root = getByTestId('demo-cta');
    expect(root.className).toMatch(/overflow-x-clip/);
    const row = root.querySelector('.mx-auto');
    expect(row?.className).toMatch(/flex-col/);
    expect(row?.className).toMatch(/sm:flex-row/);
    expect(getByTestId('demo-cta-get-yours')).toBeTruthy();
  });
});
