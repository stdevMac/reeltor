// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';

vi.mock('next/image', () => ({
  default: ({
    src,
    alt,
    width: _width,
    height: _height,
    ...rest
  }: React.ImgHTMLAttributes<HTMLImageElement> & {
    src: string;
    width?: number;
    height?: number;
  }) => <img src={src} alt={alt ?? ''} {...rest} />,
}));

import { PublicFooter } from '@/components/public/public-footer';

afterEach(cleanup);

const base = {
  homeHref: '/en',
  brand: 'Realtor',
  whatIs: 'Realtor is the AI assistant that answers your buyers on WhatsApp.',
  poweredBy: 'Powered by Realtor.',
  rights: '© 2026 Realtor',
};

describe('PublicFooter', () => {
  it('always shows the brand wordmark linking home and the what-is line', () => {
    const { getByText, getAllByRole } = render(<PublicFooter {...base} />);
    expect(getByText('Realtor')).toBeTruthy();
    expect(getByText(base.whatIs)).toBeTruthy();
    // The wordmark link points at the marketing home.
    const homeLinks = getAllByRole('link').filter(
      (a) => a.getAttribute('href') === '/en',
    );
    expect(homeLinks.length).toBeGreaterThan(0);
  });

  it('renders an emphasized CTA when one is provided (demo surfaces)', () => {
    const { getByText } = render(
      <PublicFooter
        {...base}
        cta={{ href: '/en/sign-up?intent=golive&via=demo-web', label: 'Get your own Realtor' }}
      />,
    );
    const cta = getByText('Get your own Realtor').closest('a');
    expect(cta?.getAttribute('href')).toContain('intent=golive');
  });

  it('omits the CTA on real buyer pages so it never competes with the agent', () => {
    const { queryByText } = render(<PublicFooter {...base} />);
    expect(queryByText('Get your own Realtor')).toBeNull();
  });

  it('shows the AI disclosure when given, prefixed by the powered-by label', () => {
    const disclosure = 'Conversations on this site are handled by Ana and their Realtor AI assistant.';
    const { getByText } = render(<PublicFooter {...base} disclosure={disclosure} />);
    expect(getByText('Powered by Realtor.')).toBeTruthy();
    expect(getByText(disclosure)).toBeTruthy();
  });

  it('falls back to a bare attribution label when no disclosure is given (/p, /v)', () => {
    const { getByText } = render(<PublicFooter {...base} />);
    expect(getByText('Powered by Realtor.')).toBeTruthy();
    expect(getByText('© 2026 Realtor')).toBeTruthy();
  });

  it('renders Terms and Privacy links when legal is provided', () => {
    const { getByRole } = render(
      <PublicFooter
        {...base}
        legal={{
          termsHref: '/en/terms',
          privacyHref: '/en/privacy',
          termsLabel: 'Terms',
          privacyLabel: 'Privacy',
        }}
      />,
    );
    const terms = getByRole('link', { name: 'Terms' });
    expect(terms.getAttribute('href')).toBe('/en/terms');
    expect(terms.className).toContain('min-h-11');
    expect(getByRole('link', { name: 'Privacy' }).className).toContain('min-h-11');
  });
});
