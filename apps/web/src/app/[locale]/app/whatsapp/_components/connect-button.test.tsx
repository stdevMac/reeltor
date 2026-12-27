// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const refreshSpy = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshSpy }),
}));

import { ConnectButton } from './connect-button';

afterEach(() => {
  cleanup();
  refreshSpy.mockReset();
  vi.unstubAllGlobals();
});

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderConnectButton() {
  render(
    <ConnectButton
      locale="en"
      label="Connect WhatsApp"
      redirectingLabel="Connecting..."
      connectedLabel="WhatsApp connected."
      errorLabel="Could not connect."
      configLabel="Connection is not configured."
      rateLimitedLabel="Try again later."
      numberInUseLabel="Number already connected."
      contactHref="mailto:support@example.com"
      contactSupportLabel="Contact support"
    />,
  );
}

describe('ConnectButton', () => {
  it('locks while the connect request is in flight so double-clicks cannot create two handoffs', () => {
    const deferred = deferredResponse();
    const fetchSpy = vi.fn(() => deferred.promise);
    vi.stubGlobal('fetch', fetchSpy);

    renderConnectButton();

    const button = screen.getByRole('button', { name: 'Connect WhatsApp' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(fetchSpy).toHaveBeenCalledTimes(1);

    deferred.resolve(
      new Response(JSON.stringify({ error: 'config' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  it('refreshes and shows a success banner when OSS /api/whatsapp/connect returns { ok: true, mode }', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, mode: 'meta-cloud' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    renderConnectButton();

    fireEvent.click(screen.getByRole('button', { name: 'Connect WhatsApp' }));

    await waitFor(() => {
      expect(screen.getByTestId('whatsapp-connect-success').textContent).toBe(
        'WhatsApp connected.',
      );
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains when another agent already holds the number', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'number_in_use' }, { status: 409 })),
    );
    renderConnectButton();
    fireEvent.click(screen.getByRole('button', { name: 'Connect WhatsApp' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Number already connected.'),
    );
  });
});
