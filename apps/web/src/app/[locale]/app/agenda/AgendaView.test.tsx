// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { AgendaView } from './AgendaView';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const messages = {
  agenda: {
    title: 'Agenda',
    week: 'Week',
    day: 'Day',
    today: 'Today',
    previous: 'Previous',
    next: 'Next',
    empty: 'Nothing booked in this window.',
    upcoming: 'Coming up',
    emptyBody: 'Set weekly hours so the AI can offer slots.',
    emptyCta: 'Set viewing hours',
    openConversation: 'Open conversation',
    unnamedBuyer: 'Buyer',
    noShowRate: 'No-show rate',
    noShowRateEmpty: 'Not enough data yet',
  },
  viewing: {
    approve: 'Approve',
    decline: 'Decline',
    cancel: 'Cancel viewing',
    cancelConfirm: 'Sure?',
    error: 'Something failed',
    errorPassed: 'Too late',
    cancelConfirmNotTold: 'Cancel? Tell the buyer yourself.',
    buyerNotTold: 'Nobody told the buyer.',
    outcomeQuestion: 'Did it happen?',
    outcomeAttended: 'They came',
    outcomeNoShow: 'No show',
    outcome: {
      attended: 'Attended',
      no_show: 'No show',
      cancelled_onsite: 'Cancelled on site',
    },
    status: {
      pending: 'Pending',
      confirmed: 'Confirmed',
      declined: 'Declined',
      cancelled: 'Cancelled',
      expired: 'Expired',
      completed: 'Completed',
    },
  },
};

const day = (iso: string) => new Date(iso).toISOString();

function view(extra?: Partial<React.ComponentProps<typeof AgendaView>>) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <AgendaView
        locale="en"
        timezone="UTC"
        mode="week"
        anchorIso={day('2026-07-27T00:00:00Z')}
        nowIso={new Date().toISOString()}
        dayStartsIso={[
          day('2026-07-27T00:00:00Z'),
          day('2026-07-28T00:00:00Z'),
          day('2026-07-29T00:00:00Z'),
          day('2026-07-30T00:00:00Z'),
          day('2026-07-31T00:00:00Z'),
          day('2026-08-01T00:00:00Z'),
          day('2026-08-02T00:00:00Z'),
        ]}
        viewings={[
          {
            id: 'v1',
            own: true,
            startAtIso: day('2026-07-30T15:00:00Z'),
            endAtIso: day('2026-07-30T15:30:00Z'),
            status: 'confirmed',
            outcome: null,
            buyerName: 'Ana',
            listingLabel: 'Palermo 1200',
            conversationId: 'c1',
          },
        ]}
        noShow={{ attended: 3, noShow: 1, rate: 0.25 }}
        hasHours={false}
        upcoming={[]}
        {...extra}
      />
    </NextIntlClientProvider>
  );
}

describe('AgendaView', () => {
  it('renders seven day columns for a week', () => {
    render(view());
    expect(screen.getAllByTestId('agenda-day')).toHaveLength(7);
  });

  it('places a viewing under its local day with buyer and listing', () => {
    render(view());
    const cell = screen.getByTestId('agenda-viewing-v1');
    expect(cell.textContent).toContain('Ana');
    expect(cell.textContent).toContain('Palermo 1200');
  });

  it('shows the no-show rate as a percentage', () => {
    render(view());
    expect(screen.getByTestId('agenda-noshow').textContent).toContain('25%');
  });

  it('shows the empty message when the window has nothing', () => {
    render(view({ viewings: [] }));
    expect(screen.getByText('Nothing booked in this window.')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Set viewing hours' }).getAttribute('href'))
      .toBe('/en/app/availability');
  });

  it('asks for hours only from an agent who has none', () => {
    render(view({ viewings: [], hasHours: true }));
    expect(screen.getByText('Nothing booked in this window.')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Set viewing hours' })).toBeNull();
  });

  it('leads to the next visits after the days on screen', () => {
    const startAtIso = day('2026-08-03T10:30:00Z');
    render(
      view({
        viewings: [],
        upcoming: [{ id: 'v2', startAtIso, status: 'pending', buyerName: 'Lucía' }],
      }),
    );
    const link = screen.getByRole('link', { name: /Lucía/ });
    expect(link.textContent).toContain('10:30');
    expect(link.textContent).toContain('Pending');
    expect(link.getAttribute('href')).toBe(`?mode=week&anchor=${startAtIso}`);
  });

  it('shows the new window after a prev/next navigation re-renders it', () => {
    const { rerender } = render(view());
    rerender(view({ viewings: [] }));
    expect(screen.queryByTestId('agenda-viewing-v1')).toBeNull();
  });

  it('steps to the next local week when DST ends inside the window', () => {
    // Monday 2026-10-26 00:00 in New York (EDT); DST ends on Sunday Nov 1.
    render(view({ timezone: 'America/New_York', anchorIso: day('2026-10-26T04:00:00Z') }));
    const href = screen.getByRole('link', { name: 'Next' }).getAttribute('href')!;
    const anchor = new Date(new URLSearchParams(href.slice(1)).get('anchor')!);
    expect(
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(anchor),
    ).toBe('2026-11-02');
  });

  it("shows a teammate's past viewing without the outcome buttons", () => {
    const past = (own: boolean) => ({
      id: 'v1',
      own,
      startAtIso: day('2026-07-30T15:00:00Z'),
      endAtIso: day('2026-07-30T15:30:00Z'),
      status: 'confirmed',
      outcome: null,
      buyerName: 'Ana',
      listingLabel: null,
      conversationId: null,
    });
    const nowIso = day('2026-07-31T00:00:00Z');
    render(view({ viewings: [past(true)], nowIso }));
    expect(screen.getByText('They came')).toBeDefined();
    cleanup();
    render(view({ viewings: [past(false)], nowIso }));
    expect(screen.queryByText('They came')).toBeNull();
  });

  describe('deciding a visit that is still to come', () => {
    const nowIso = day('2026-07-28T00:00:00Z');
    const visit = (status: string, own = true) => [
      {
        id: 'v1',
        own,
        startAtIso: day('2099-07-30T15:00:00Z'),
        endAtIso: day('2099-07-30T15:30:00Z'),
        status,
        outcome: null,
        buyerName: 'Ana',
        listingLabel: null,
        // In a team the buyer's thread can be closed to the visit's agent.
        conversationId: null,
      },
    ];
    const week = {
      nowIso,
      anchorIso: day('2099-07-27T00:00:00Z'),
      dayStartsIso: [day('2099-07-30T00:00:00Z')],
    };
    const answer = (ok: boolean, body: object) => {
      const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok, json: async () => body }));
      vi.stubGlobal('fetch', fetch);
      return fetch;
    };

    it.each([
      ['pending', 'Approve', 'approve', 'confirmed', 'Confirmed'],
      ['pending', 'Decline', 'decline', 'declined', 'Declined'],
      ['confirmed', 'Cancel viewing', 'cancel', 'cancelled', 'Cancelled'],
    ])('%s: %s', async (from, button, action, to, label) => {
      vi.stubGlobal('confirm', () => true);
      const fetch = answer(true, { ok: true, status: to });
      render(view({ ...week, viewings: visit(from) }));
      expect(screen.queryByText('Open conversation')).toBeNull();
      fireEvent.click(screen.getByText(button));
      expect(await screen.findByText(label)).toBeDefined();
      expect(fetch.mock.calls[0]![0]).toBe('/api/viewings/v1');
      expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ action });
      expect(screen.queryByText(button)).toBeNull();
    });

    it('says when nobody tells the buyer', async () => {
      const confirm = vi.fn((_text: string) => true);
      vi.stubGlobal('confirm', confirm);
      answer(true, { ok: true, status: 'cancelled' });
      const [v] = visit('confirmed');
      render(view({ ...week, viewings: [{ ...v!, buyerTold: false }] }));
      fireEvent.click(screen.getByText('Cancel viewing'));
      expect(confirm).toHaveBeenCalledWith(messages.viewing.cancelConfirmNotTold);
      expect(await screen.findByText(messages.viewing.buyerNotTold)).toBeDefined();
    });

    it('cancels nothing without the confirmation', () => {
      vi.stubGlobal('confirm', () => false);
      const fetch = answer(true, {});
      render(view({ ...week, viewings: visit('confirmed') }));
      fireEvent.click(screen.getByText('Cancel viewing'));
      expect(fetch).not.toHaveBeenCalled();
    });

    it('says when the time has passed', async () => {
      answer(false, { error: 'viewing_passed' });
      render(view({ ...week, viewings: visit('pending') }));
      fireEvent.click(screen.getByText('Approve'));
      expect(await screen.findByText('Too late')).toBeDefined();
    });

    it("offers nothing on a teammate's visit", () => {
      render(view({ ...week, viewings: visit('pending', false) }));
      expect(screen.queryByText('Approve')).toBeNull();
    });
  });

  it('renders the server clock first, so HTML and hydration agree', () => {
    const html = renderToString(view({ nowIso: day('2026-07-30T14:59:00Z') }));
    expect(html).toContain('data-today');
    expect(html).not.toContain('They came');
  });
});
