// @vitest-environment happy-dom
import { describe, expect, it, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { vi } from 'vitest';
import { EmptyListings } from './_components/empty-listings';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

afterEach(cleanup);

describe('EmptyListings', () => {
  const props = {
    locale: 'en',
    body: 'No listings yet.',
    manualCta: 'Add one manually',
    pasteLabels: {
      title: 'Paste a portal link',
      description: 'Zonaprop, Bayut and more.',
      placeholder: 'https://',
      submit: 'Import',
      submitting: 'Importing',
      errors: {
        unsupportedSource: 'x', network: 'x', failed: 'x', empty: 'x',
        limitExceeded: 'x', upgradeCta: 'x', viewerReadOnly: 'x',
      },
    },
  };

  it('offers the portal paste as the primary action', () => {
    render(<EmptyListings {...props} />);
    expect(screen.getByRole('textbox', { name: 'Paste a portal link' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
  });

  it('keeps the manual form as a secondary link, not a button', () => {
    render(<EmptyListings {...props} />);
    const manual = screen.getByRole('link', { name: 'Add one manually' });
    expect(manual.getAttribute('href')).toBe('/en/app/listings/new');
  });
});
