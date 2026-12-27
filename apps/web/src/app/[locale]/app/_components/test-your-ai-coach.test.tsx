// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TestYourAiCoach } from './test-your-ai-coach';

const LABELS = {
  title: 'Test your AI',
  body: 'Open your published storefront.',
  step1: 'Save your personal number, then connect WhatsApp.',
  step1WebChat: 'Ensure your listing is active and published.',
  step2: 'Have at least one active listing.',
  step3: 'Message your work number.',
  step3WebChat: 'Send a test message in Web Chat.',
  ctaWhatsapp: 'Open WhatsApp setup',
  ctaWebChat: 'Open storefront Web Chat',
  ctaListing: 'Add an Active listing',
  dismiss: 'Dismiss',
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('TestYourAiCoach', () => {
  it('points to /app/whatsapp by default when whatsappEnabled is omitted', () => {
    render(
      <TestYourAiCoach
        userId="u-wa"
        locale="en"
        workWhatsappReady={false}
        hasActiveListing={true}
        labels={LABELS}
      />,
    );

    const link = screen.getByRole('link', { name: LABELS.ctaWhatsapp });
    expect(link.getAttribute('href')).toBe('/en/app/whatsapp');
  });

  it('points to storefrontHref instead of /app/whatsapp when whatsappEnabled is false', () => {
    render(
      <TestYourAiCoach
        userId="u-web"
        locale="en"
        workWhatsappReady={false}
        hasActiveListing={true}
        whatsappEnabled={false}
        storefrontHref="/en/p/palermo-loft"
        labels={LABELS}
      />,
    );

    expect(screen.queryByRole('link', { name: LABELS.ctaWhatsapp })).toBeNull();
    const link = screen.getByRole('link', { name: LABELS.ctaWebChat });
    expect(link.getAttribute('href')).toBe('/en/p/palermo-loft');
    expect(screen.getByText(LABELS.step1WebChat)).toBeTruthy();
    expect(screen.getByText(LABELS.step3WebChat)).toBeTruthy();
  });
});
