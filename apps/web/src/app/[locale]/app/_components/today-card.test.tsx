// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TodayCard, todayViewingHref } from './today-card';

afterEach(() => cleanup());

const LABELS = {
  title: 'Today',
  viewingsTitle: "Today's viewings",
  noViewings: 'No viewings scheduled for today.',
  overnightLeads: 'New leads',
  overnightMessages: 'New messages',
  since: 'since last night',
  unnamedBuyer: 'Web visitor',
};

describe('todayViewingHref', () => {
  it('opens the conversation when one is attached', () => {
    expect(todayViewingHref('en', { conversationId: 'conv-1' })).toBe(
      '/en/app/inbox/conv-1',
    );
  });

  it('falls back to the day agenda when there is no conversation', () => {
    expect(todayViewingHref('es-AR', { conversationId: null })).toBe(
      '/es-AR/app/agenda?mode=day',
    );
  });
});

describe('TodayCard', () => {
  it('renders a linked viewing row with listing label', () => {
    render(
      <TodayCard
        locale="en"
        timezone="UTC"
        today={{
          overnightLeads: 0,
          overnightMessages: 0,
          viewings: [
            {
              id: 'v1',
              startAt: new Date('2026-09-07T15:00:00Z'),
              buyerName: 'Camila R.',
              status: 'confirmed',
              listingId: 'l1',
              conversationId: 'c1',
              listingLabel: 'Recoleta 3 amb',
            },
          ],
        }}
        labels={LABELS}
      />,
    );

    const row = screen.getByRole('link', { name: /Camila R/i });
    expect(row.getAttribute('href')).toBe('/en/app/inbox/c1');
    expect(row.textContent).toContain('Recoleta 3 amb');
  });
});
