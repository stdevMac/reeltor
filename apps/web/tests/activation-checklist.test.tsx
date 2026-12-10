// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ActivationChecklist } from '@/app/[locale]/app/_components/activation-checklist';

afterEach(() => cleanup());

const labels = {
  title: 'Get set up',
  progress: '1 of 4 steps complete',
  statusDone: 'Done',
  statusTodo: 'To do',
  profile: { title: 'Profile basics', description: 'Profile ready.' },
  personalWhatsapp: { title: 'Save personal WhatsApp', description: 'Private handoff number.' },
  listing: { title: 'Create first listing', description: 'Add a real listing.' },
  workWhatsapp: { title: 'Connect work WhatsApp', description: 'Pair the AI number.' },
  celebrationTitle: 'Live',
  celebrationBody: 'Ready',
  celebrationDismiss: 'Dismiss',
};

describe('ActivationChecklist', () => {
  it('renders the expanded go-live checklist with separate personal and work WhatsApp steps', () => {
    render(
      <ActivationChecklist
        locale="en"
        userId="u1"
        state={{
          profile: true,
          personalWhatsapp: false,
          listing: false,
          firstVideo: false,
          latestListingId: null,
          workWhatsapp: false,
          sameNumber: false,
          complete: false,
        }}
        labels={labels}
      />,
    );

    expect(screen.getByText('1/4')).toBeTruthy();
    expect(screen.getByText('Save personal WhatsApp')).toBeTruthy();
    expect(screen.getByText('Connect work WhatsApp')).toBeTruthy();
    expect(screen.queryByText(/first listing video/i)).toBeNull();
    expect(screen.getByRole('link', { name: /save personal whatsapp/i }).getAttribute('href'))
      .toBe('/en/app/whatsapp');

    const list = screen.getByRole('list');
    const rowText = list.textContent ?? '';
    expect(rowText.indexOf('Save personal WhatsApp')).toBeLessThan(
      rowText.indexOf('Connect work WhatsApp'),
    );
    expect(rowText.indexOf('Connect work WhatsApp')).toBeLessThan(
      rowText.indexOf('Create first listing'),
    );
  });

  it('keeps the personal WhatsApp step open when work and personal are the same', () => {
    render(
      <ActivationChecklist
        locale="en"
        userId="u1"
        state={{
          profile: true,
          personalWhatsapp: true,
          listing: true,
          firstVideo: false,
          latestListingId: 'listing-1',
          workWhatsapp: true,
          sameNumber: true,
          complete: false,
        }}
        labels={{
          ...labels,
          personalWhatsapp: {
            title: 'Save personal WhatsApp',
            description: 'Use a different personal number.',
          },
          sameNumberNote: 'Escalations go to email.',
        }}
      />,
    );

    expect(screen.getByTestId('activation-same-number').textContent).toMatch(
      /email/i,
    );
    expect(screen.getByText('Use a different personal number.')).toBeTruthy();
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('celebrates when complete is true even if firstVideo is still false', () => {
    render(
      <ActivationChecklist
        locale="en"
        userId="u1"
        state={{
          profile: true,
          personalWhatsapp: true,
          listing: true,
          firstVideo: false,
          latestListingId: 'listing-1',
          workWhatsapp: true,
          sameNumber: false,
          complete: true,
        }}
        labels={labels}
      />,
    );

    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.queryByText('Create first listing')).toBeNull();
    expect(screen.queryByText(/first listing video/i)).toBeNull();
  });

  it('highlights the next open step when nextStep copy is provided', () => {
    render(
      <ActivationChecklist
        locale="en"
        userId="u1"
        state={{
          profile: true,
          personalWhatsapp: false,
          listing: false,
          firstVideo: false,
          latestListingId: null,
          workWhatsapp: false,
          sameNumber: false,
          complete: false,
        }}
        labels={{
          ...labels,
          nextStep: 'Next step',
          continueLabel: 'Continue',
        }}
      />,
    );

    expect(screen.getByText('Next step')).toBeTruthy();
    expect(screen.getByRole('link', { name: /continue/i }).getAttribute('href')).toBe(
      '/en/app/whatsapp',
    );
  });
});
