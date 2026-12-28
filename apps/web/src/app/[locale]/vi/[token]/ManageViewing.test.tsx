// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { ManageViewing } from './ManageViewing';

const pushMock = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  pushMock.mockClear();
});

const labels = {
  manageTitle: 'Your viewing',
  manageCancel: 'Cancel viewing',
  manageCancelConfirm: 'Cancel this viewing?',
  manageCancelled: 'This viewing is cancelled.',
  manageReschedule: 'Pick another time',
  manageRescheduleConfirm: 'Cancel this viewing and pick another time?',
  manageRescheduling: 'Cancelling…',
  manageWhen: 'When',
  manageWhere: 'Where',
  manageCancelError: 'Could not cancel. Please try again.',
  addToGoogleCalendar: 'Add to Google Calendar',
  downloadIcs: 'Download .ics',
  whatsappCta: 'Message on WhatsApp',
  viewingEventTitle: 'Property viewing',
};

describe('ManageViewing', () => {
  it('renders Google Calendar, .ics download, and WhatsApp links on active viewings', () => {
    render(
      <ManageViewing
        token={'a'.repeat(32)}
        viewingId="v1"
        whenText="Mon, Jun 8, 17:00"
        listingLabel="Av. Libertador 1200"
        rescheduleHref="/en/p/palermo/book"
        startAtIso="2026-06-08T17:00:00.000Z"
        endAtIso="2026-06-08T17:30:00.000Z"
        waUrl="https://wa.me/5491155555555"
        labels={labels}
      />,
    );

    const gcal = screen.getByRole('link', { name: 'Add to Google Calendar' });
    expect(gcal.getAttribute('href')).toContain(
      'https://calendar.google.com/calendar/render',
    );
    expect(gcal.getAttribute('href')).toContain('20260608T170000Z');

    const ics = screen.getByRole('link', { name: 'Download .ics' });
    expect(ics.getAttribute('href')).toContain('data:text/calendar');
    // The same event as the booking page's file, so calendars replace it.
    expect(decodeURIComponent(ics.getAttribute('href')!)).toContain('UID:viewing-v1@calendar');
    expect(ics.getAttribute('download')).toBe('viewing.ics');

    const wa = screen.getByRole('link', { name: 'Message on WhatsApp' });
    expect(wa.getAttribute('href')).toBe('https://wa.me/5491155555555');
  });

  it('cancels the current viewing with confirmation before navigating to rescheduleHref', async () => {
    const confirmMock = vi.fn().mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('confirm', confirmMock);
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ManageViewing
        token={'b'.repeat(32)}
        viewingId="v1"
        whenText="Mon, Jun 8, 17:00"
        listingLabel="Av. Libertador 1200"
        rescheduleHref="/en/p/palermo/book"
        startAtIso="2026-06-08T17:00:00.000Z"
        endAtIso="2026-06-08T17:30:00.000Z"
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pick another time' }));

    expect(confirmMock).toHaveBeenCalledWith(
      'Cancel this viewing and pick another time?',
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/public/viewings/${'b'.repeat(32)}`,
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      action: 'cancel',
    });
    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith('/en/p/palermo/book'),
    );
  });

  it('does not cancel or navigate when reschedule confirmation is declined', () => {
    const confirmMock = vi.fn().mockReturnValue(false);
    const fetchMock = vi.fn();
    vi.stubGlobal('confirm', confirmMock);
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ManageViewing
        token={'c'.repeat(32)}
        viewingId="v1"
        whenText="Mon, Jun 8, 17:00"
        listingLabel={null}
        rescheduleHref="/en/p/palermo/book"
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pick another time' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('shows error and does not navigate if cancel fails during reschedule', async () => {
    const confirmMock = vi.fn().mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });
    vi.stubGlobal('confirm', confirmMock);
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ManageViewing
        token={'d'.repeat(32)}
        viewingId="v1"
        whenText="Mon, Jun 8, 17:00"
        listingLabel={null}
        rescheduleHref="/en/p/palermo/book"
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pick another time' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        labels.manageCancelError,
      );
    });
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('offers no cancel or calendar links for a viewing that already started', () => {
    render(
      <ManageViewing
        token={'a'.repeat(32)}
        viewingId="v1"
        whenText="Mon, Jun 8, 17:00"
        listingLabel="Av. Libertador 1200"
        rescheduleHref="/en/p/palermo/book"
        startAtIso="2026-06-08T17:00:00.000Z"
        endAtIso="2026-06-08T17:30:00.000Z"
        past
        labels={labels}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Cancel viewing' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Download .ics' })).toBeNull();
    // Booking again needs no cancel first, so it is a plain link.
    expect(
      screen.getByRole('link', { name: 'Pick another time' }).getAttribute('href'),
    ).toBe('/en/p/palermo/book');
  });
});
