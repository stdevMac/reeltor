// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { ViewingCard } from './ViewingCard';

afterEach(() => cleanup());

const messages = {
  viewing: {
    request: 'Viewing request',
    approve: 'Approve',
    decline: 'Decline',
    error: 'Could not update. Please try again.',
    cancel: 'Cancel viewing',
    cancelConfirm: 'Cancel this viewing? The buyer is told right away.',
    status: {
      pending: 'Pending',
      confirmed: 'Confirmed',
      declined: 'Declined',
      cancelled: 'Cancelled',
      expired: 'Expired',
      completed: 'Completed',
    },
    outcomeQuestion: 'Did it happen?',
    outcomeAttended: 'They came',
    outcomeNoShow: 'No show',
    outcome: {
      attended: 'Attended',
      no_show: 'No show',
      cancelled_onsite: 'Cancelled on site',
    },
  },
};

describe('ViewingCard', () => {
  it('shows Approve/Decline for a pending viewing', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ViewingCard viewing={{ id: 'v1', status: 'pending', startAt: '2026-06-08T17:00:00Z', buyerName: 'Ana' }} timezone="UTC" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(/Approve/)).toBeDefined();
    expect(screen.getByText(/Decline/)).toBeDefined();
  });

  it('re-enables the buttons and shows an error when the action rejects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ViewingCard viewing={{ id: 'v1', status: 'pending', startAt: '2026-06-08T17:00:00Z', buyerName: 'Ana' }} timezone="UTC" />
        </NextIntlClientProvider>,
      );
      fireEvent.click(screen.getByText('Approve'));
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(messages.viewing.error);
      });
      // Buttons re-enabled — not stuck in the busy/disabled state forever.
      expect((screen.getByText('Approve') as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByText('Decline') as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers Cancel on a confirmed viewing and posts action:cancel', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, status: 'cancelled' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', () => true);
    try {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ViewingCard
            viewing={{ id: 'v9', status: 'confirmed', startAt: '2026-06-08T17:00:00Z', buyerName: 'Ana' }}
            timezone="UTC"
          />
        </NextIntlClientProvider>,
      );
      fireEvent.click(screen.getByText('Cancel viewing'));
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/viewings/v9',
          expect.objectContaining({ body: JSON.stringify({ action: 'cancel' }) }),
        );
      });
      expect(screen.getByText('Cancelled')).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not fire the request when the agent dismisses the confirm', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('confirm', () => false);
    try {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ViewingCard
            viewing={{ id: 'v9', status: 'confirmed', startAt: '2026-06-08T17:00:00Z', buyerName: 'Ana' }}
            timezone="UTC"
          />
        </NextIntlClientProvider>,
      );
      fireEvent.click(screen.getByText('Cancel viewing'));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByText('Confirmed')).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not offer Cancel once the viewing is already cancelled', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ViewingCard
          viewing={{ id: 'v9', status: 'cancelled', startAt: '2026-06-08T17:00:00Z', buyerName: 'Ana' }}
          timezone="UTC"
        />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByText('Cancel viewing')).toBeNull();
  });

  it('adopts a status that changed on the server while the card was open', () => {
    const card = (status: string) => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <ViewingCard viewing={{ id: 'v1', status, startAt: '2099-06-08T17:00:00Z', buyerName: 'Ana' }} timezone="UTC" />
      </NextIntlClientProvider>
    );
    const { rerender } = render(card('pending'));
    rerender(card('cancelled'));
    expect(screen.queryByText('Approve')).toBeNull();
    expect(screen.getByText('Cancelled')).toBeDefined();
  });
});
