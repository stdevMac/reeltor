// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CreateTeamBanner } from './create-team-banner';

const LABELS = {
  title: 'Ready for your brokerage?',
  body: 'Create a Team to invite agents.',
  cta: 'Create Team',
  dismiss: 'Dismiss',
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('CreateTeamBanner', () => {
  it('renders the team prompt and persists dismissal in localStorage per user', () => {
    render(
      <CreateTeamBanner
        userId="u-1"
        teamHref="/en/app/team"
        labels={LABELS}
      />,
    );

    expect(screen.getByTestId('create-team-prompt')).toBeTruthy();
    expect(screen.getByRole('link', { name: LABELS.cta }).getAttribute('href')).toBe('/en/app/team');

    fireEvent.click(screen.getByRole('button', { name: LABELS.dismiss }));

    expect(screen.queryByTestId('create-team-prompt')).toBeNull();
    expect(window.localStorage.getItem('reeltor:create-team-dismissed:u-1')).toBe('1');
  });

  it('stays hidden on mount when already dismissed for that user', () => {
    window.localStorage.setItem('reeltor:create-team-dismissed:u-2', '1');
    render(
      <CreateTeamBanner
        userId="u-2"
        teamHref="/en/app/team"
        labels={LABELS}
      />,
    );

    expect(screen.queryByTestId('create-team-prompt')).toBeNull();
  });
});
