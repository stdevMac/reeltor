// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { AgendaView } from './AgendaView';

afterEach(() => cleanup());

const messages = {
  agenda: {
    title: 'Agenda',
    week: 'Week',
    day: 'Day',
    today: 'Today',
    previous: 'Previous',
    next: 'Next',
    empty: 'Nothing booked in this window.',
    emptyBody: 'Set weekly hours so the AI can offer slots.',
    emptyCta: 'Set viewing hours',
    openConversation: 'Open conversation',
    unnamedBuyer: 'Buyer',
    noShowRate: 'No-show rate',
    noShowRateEmpty: 'Not enough data yet',
  },
  viewing: {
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
});
