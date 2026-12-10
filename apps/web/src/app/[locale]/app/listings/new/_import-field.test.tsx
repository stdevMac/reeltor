// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportFromUrlField } from './_import-field';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ImportFromUrlField', () => {
  const labels = {
    title: 'Import from URL',
    description: 'Paste a portal URL.',
    placeholder: 'https://example.com/listing',
    submit: 'Import',
    submitting: 'Importing',
    successHint: 'Review and save.',
    nextStepsTitle: 'What happens next',
    nextSteps: [
      'We create a private draft.',
      'You review photos and details.',
      'Then you publish or generate a video.',
    ],
    errors: {
      unsupportedSource: 'Unsupported.',
      network: 'Network.',
      failed: 'Failed.',
      empty: 'Empty.',
      limitExceeded: 'Import limit reached.',
      upgradeCta: 'Upgrade to Pro',
      viewerReadOnly: 'View only. Ask your manager.',
    },
  };

  it('explains the import handoff before the user submits a URL', () => {
    render(
      <ImportFromUrlField
        locale="en"
        labels={labels}
      />,
    );

    expect(screen.getByText('What happens next')).toBeTruthy();
    expect(screen.getByText('We create a private draft.')).toBeTruthy();
    expect(screen.getByText('You review photos and details.')).toBeTruthy();
    expect(screen.getByText('Then you publish or generate a video.')).toBeTruthy();
  });

  it('gives the import URL textbox an accessible name', () => {
    render(<ImportFromUrlField locale="en" labels={labels} />);

    expect(screen.getByRole('textbox', { name: 'Import from URL' })).toBeTruthy();
  });

  it('keeps the import request single-flight while the enqueue POST is pending', async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<ImportFromUrlField locale="en" labels={labels} />);

    const input = screen.getByRole('textbox', { name: 'Import from URL' }) as HTMLInputElement;
    const form = input.closest('form');
    if (!form) throw new Error('missing form');

    fireEvent.change(input, { target: { value: 'https://example.com/listing' } });
    fireEvent.submit(form);

    const button = screen.getByRole('button', { name: 'Importing' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    fireEvent.submit(form);
    expect(fetchMock).toHaveBeenCalledOnce();

    resolveFetch(
      new Response(JSON.stringify({ id: 'imp_1', status: 'pending' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  });
});
