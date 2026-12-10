// @vitest-environment happy-dom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { ImportStatus } from './_import-status';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const REASONS = {
  blocked_by_portal: 'The portal blocked the request.',
  no_listing_data: 'That page had no listing on it.',
  listing_gone: 'That listing is no longer online.',
  timeout: 'The portal took too long to answer.',
  unsupported_source: 'That portal is not supported yet.',
  unknown: 'We could not read that listing.',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ImportStatus failure reason', () => {
  it('renders the localized reason for the returned failureCode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          status: 'failed',
          photoStatus: null,
          error: 'import_failed',
          failureCode: 'blocked_by_portal',
        }),
      ),
    );

    render(
      <ImportStatus
        importId="11111111-1111-1111-1111-111111111111"
        label="Importing"
        timeoutLabel="Took too long"
        reasonLabels={REASONS}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText('The portal blocked the request.')).toBeTruthy(),
    );
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('falls back to the unknown reason for an unrecognized code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          status: 'failed',
          photoStatus: null,
          error: 'import_failed',
          failureCode: 'martian_interference',
        }),
      ),
    );

    render(
      <ImportStatus
        importId="22222222-2222-2222-2222-222222222222"
        label="Importing"
        timeoutLabel="Took too long"
        reasonLabels={REASONS}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText('We could not read that listing.')).toBeTruthy(),
    );
  });
});
