// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { CommandPalette } from './command-palette';

const LABELS = {
  openLabel: 'Open command palette',
  triggerHint: 'Search and jump',
  placeholder: 'Search',
  noResults: 'No results',
  closeLabel: 'Close',
};

afterEach(() => {
  cleanup();
});

describe('CommandPalette', () => {
  it('keeps the desktop trigger out of the bottom-right consent panel zone', () => {
    render(
      <CommandPalette
        locale="en"
        labels={LABELS}
        items={[{ id: 'home', label: 'Home', href: '/en/app' }]}
      />,
    );

    const trigger = screen.getByTestId('command-palette-trigger');
    expect(trigger.className).toContain('top-4');
    expect(trigger.className).toContain('right-4');
    expect(trigger.className).not.toContain('bottom-16');
  });

  it('labels the search combobox with the visible search prompt', () => {
    render(
      <CommandPalette
        locale="en"
        labels={LABELS}
        items={[{ id: 'home', label: 'Home', href: '/en/app' }]}
      />,
    );

    fireEvent.click(screen.getByTestId('command-palette-trigger'));

    expect(screen.getByRole('combobox', { name: LABELS.placeholder })).toBeTruthy();
  });
});
