// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
import { CopyInviteLink } from './copy-invite-link';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('copies the join link', async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<CopyInviteLink locale="en" token="abc" />);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText('invite.copied');
  expect(writeText).toHaveBeenCalledWith(
    `${window.location.origin}/en/app/team/join?token=abc`,
  );
});

it('shows the link when the clipboard is unavailable', async () => {
  vi.stubGlobal('navigator', {});
  render(<CopyInviteLink locale="en" token="abc" />);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/\/en\/app\/team\/join\?token=abc$/);
});
