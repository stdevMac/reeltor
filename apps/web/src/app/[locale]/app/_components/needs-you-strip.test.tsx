// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NeedsYouStrip } from './needs-you-strip';

const LABELS = {
  title: 'Needs you now',
  allClear: 'Nothing is waiting on you.',
  hotLeads: 'Hot leads',
  hotLeadsHint: 'active in the last 48 h',
  awaitingReply: 'Awaiting your reply',
  awaitingReplyHint: 'the AI paused for you',
  viewingsToday: 'Viewings today',
  viewingsTodayHint: 'confirmed and pending',
};

afterEach(() => cleanup());

describe('NeedsYouStrip', () => {
  it('deep-links each card to the filtered view it counts', () => {
    render(
      <NeedsYouStrip
        locale="en"
        hotLeads={2}
        awaitingReply={1}
        viewingsToday={3}
        labels={LABELS}
      />,
    );

    expect(screen.getByRole('link', { name: /Hot leads/i }).getAttribute('href')).toBe(
      '/en/app/leads?temp=hot',
    );
    expect(
      screen.getByRole('link', { name: /Awaiting your reply/i }).getAttribute('href'),
    ).toBe('/en/app/inbox?mode=needs_agent');
    expect(
      screen.getByRole('link', { name: /Viewings today/i }).getAttribute('href'),
    ).toBe('/en/app/agenda?mode=day');
  });

  it('shows the all-clear note when nothing is waiting', () => {
    render(
      <NeedsYouStrip
        locale="en"
        hotLeads={0}
        awaitingReply={0}
        viewingsToday={0}
        labels={LABELS}
      />,
    );
    expect(screen.getByTestId('needs-you-all-clear').textContent).toBe(LABELS.allClear);
  });
});
