// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { WhatsappTrustCard } from './whatsapp-trust-card';

afterEach(() => cleanup());

describe('WhatsappTrustCard', () => {
  it('sets expectations for AI sending, handoff, and pausing before connection', () => {
    render(
      <WhatsappTrustCard
        title="How Realtor uses WhatsApp"
        items={[
          'AI replies only to buyer conversations for your listings.',
          'You can pause automation or take over from the inbox.',
          'We ping your personal number only when a deal needs you.',
        ]}
      />,
    );

    expect(screen.getByText('How Realtor uses WhatsApp')).toBeTruthy();
    expect(screen.getByText(/AI replies only/)).toBeTruthy();
    expect(screen.getByText(/pause automation/)).toBeTruthy();
    expect(screen.getByText(/personal number/)).toBeTruthy();
  });
});
