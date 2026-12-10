// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TryWhatsAppCta } from '@/app/[locale]/(marketing)/_components/try-whatsapp-cta';

describe('TryWhatsAppCta', () => {
  it('renders a wa.me link with the prefilled slug when a number is configured', () => {
    render(
      <TryWhatsAppCta
        phoneDigits="5491166666666"
        label="Try it on WhatsApp"
        prefill="Hi! I'd like to see the demo [#demo-palermo-soho-loft]"
      />,
    );
    const link = screen.getByRole('link', { name: /try it on whatsapp/i });
    const href = link.getAttribute('href')!;
    expect(href.startsWith('https://wa.me/5491166666666?text=')).toBe(true);
    expect(decodeURIComponent(href)).toContain('[#demo-palermo-soho-loft]');
  });

  it('renders nothing when no number is configured', () => {
    const { container } = render(<TryWhatsAppCta phoneDigits="" label="x" prefill="y" />);
    expect(container.firstChild).toBeNull();
  });
});
