// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import {
  PortalLinkPaste,
  resolveDestinationHref,
  type PortalLinkPasteLabels,
} from './portal-link-paste';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh: vi.fn() }),
}));

const LABELS: PortalLinkPasteLabels = {
  title: 'Paste a portal link',
  description: 'Zonaprop, Bayut and more.',
  placeholder: 'https://',
  submit: 'Import',
  submitting: 'Importing',
  errors: {
    unsupportedSource: 'Portal not supported.',
    network: 'Could not reach the site.',
    failed: 'Import failed.',
    empty: 'Paste a link first.',
    limitExceeded: 'Import limit reached.',
    upgradeCta: 'Upgrade to Pro',
    viewerReadOnly: 'View only role.',
  },
};

beforeEach(() => {
  replace.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('resolveDestinationHref', () => {
  it('substitutes {id} without accepting a function', () => {
    expect(resolveDestinationHref('/en/grader/{id}', 'tok-1')).toBe(
      '/en/grader/tok-1',
    );
    expect(
      resolveDestinationHref('/en/app/listings/new?importId={id}', 'imp-9'),
    ).toBe('/en/app/listings/new?importId=imp-9');
  });

  it('rejects templates without {id}', () => {
    expect(() => resolveDestinationHref('/en/grader', 'x')).toThrow(/\{id\}/);
  });
});

describe('PortalLinkPaste', () => {
  it('navigates on a grader cache hit, which answers ready instead of pending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ id: 'tok-1', status: 'ready' })),
    );
    render(
      <PortalLinkPaste
        locale="en"
        labels={LABELS}
        destinationHref={`/en/grader/{id}`}
      />,
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Paste a portal link' }),
      { target: { value: 'https://www.zonaprop.com.ar/x.html' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/en/grader/tok-1'));
  });

  it('navigates to the given destination with the new importId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ id: 'imp-1', status: 'pending' })),
    );
    render(
      <PortalLinkPaste
        locale="en"
        labels={LABELS}
        destinationHref={`/en/app/listings/new?importId={id}`}
      />,
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Paste a portal link' }),
      { target: { value: 'https://www.zonaprop.com.ar/x.html' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith('/en/app/listings/new?importId=imp-1'),
    );
  });

  it('shows the import limit error without a SaaS billing link when the monthly import cap is hit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'import_limit_exceeded', cap: 25, used: 25 },
          { status: 429 },
        ),
      ),
    );
    render(
      <PortalLinkPaste
        locale="en"
        labels={LABELS}
        destinationHref={`/en/app/listings/new?importId={id}`}
      />,
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Paste a portal link' }),
      { target: { value: 'https://www.zonaprop.com.ar/x.html' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Import limit reached.',
      ),
    );
    expect(screen.queryByRole('link', { name: 'Upgrade to Pro' })).toBeNull();
  });

  it('refuses an empty paste without calling the API', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(
      <PortalLinkPaste
        locale="en"
        labels={LABELS}
        destinationHref={`/en/app/listings/new?importId={id}`}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Paste a link first.'),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
