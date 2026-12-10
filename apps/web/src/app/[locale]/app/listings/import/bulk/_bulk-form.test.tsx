// @vitest-environment happy-dom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { BulkImportForm, type BulkImportLabels } from './_bulk-form';

const LABELS: BulkImportLabels = {
  placeholder: 'https://',
  submit: 'Import all',
  submitting: 'Working',
  state: { pending: 'Queued', expanding: 'Reading the page', queued: 'Importing', failed: 'Could not read' },
  summary: '{queued} queued, {skipped} skipped of {requested} found',
  itemStatus: { queued: 'Importing', done: 'Imported', skipped_cap: 'Skipped, plan limit', skipped_duplicate: 'Already imported' },
  batchFailure: { unsupported_profile_source: 'We do not read that portal yet.', unknown: 'Could not read that page.' },
  capNotice: 'Your plan limit for this cycle was reached.',
  upgradeCta: 'Upgrade to Pro',
  errors: { empty: 'Paste a profile URL first.', network: 'Could not reach the site.', limitExceeded: 'Import limit reached.', rateLimited: 'Too many bulk imports.', viewerReadOnly: 'View only role.', failed: 'Bulk import failed.' },
  reasons: { blocked_by_portal: 'The portal blocked us.', unknown: 'Unknown reason.' },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BulkImportForm', () => {
  it('shows per-URL state once the batch has fanned out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        if (String(input).endsWith('/import-from-profile')) {
          return Response.json({ id: 'b1', status: 'pending' });
        }
        return Response.json({
          status: 'queued',
          requestedCount: 2,
          queuedCount: 1,
          skippedCount: 1,
          failureCode: null,
          items: [
            { url: 'https://p/1', status: 'queued', importStatus: 'failed', failureCode: 'blocked_by_portal' },
            { url: 'https://p/2', status: 'skipped_cap', importStatus: null, failureCode: null },
          ],
        });
      }),
    );

    render(<BulkImportForm locale="en" labels={LABELS} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Import all' }), {
      target: { value: 'https://www.bayut.com/brokers/acme-1234' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import all' }));

    await waitFor(() => {
      expect(screen.getByText('The portal blocked us.')).toBeTruthy();
    });
    expect(screen.getByText('Skipped, plan limit')).toBeTruthy();
    expect(screen.getByText('1 queued, 1 skipped of 2 found')).toBeTruthy();
    expect(screen.getByText('Your plan limit for this cycle was reached.')).toBeTruthy();
  });

  it('names the unsupported portal state instead of a generic error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: 'unsupported_profile_source' }, { status: 400 }),
      ),
    );
    render(<BulkImportForm locale="en" labels={LABELS} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Import all' }), {
      target: { value: 'https://www.olx.com.br/imoveis/agencia/acme' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import all' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'We do not read that portal yet.',
      ),
    );
  });

  it('refuses an empty paste without calling the API', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    render(<BulkImportForm locale="en" labels={LABELS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import all' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Paste a profile URL first.',
      ),
    );
    expect(spy).not.toHaveBeenCalled();
  });
});
