// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  usePathname: () => '/en/pricing',
}));

vi.mock('@/lib/assistant/analytics-client', () => ({
  trackAssistantEvent: vi.fn(),
}));

import { SalesConciergeWidget } from './sales-concierge-widget';
import { CONSENT_STORAGE_KEY } from '@/lib/consent';

const labels = {
  open: 'Ask Realtor',
  close: 'Close',
  placeholder: 'Ask a question',
  send: 'Send',
  typing: 'Typing',
  error: 'Try again',
  retry: 'Retry',
  aiDisclosure: 'AI assistant',
};

function renderWidget() {
  return render(<SalesConciergeWidget locale="en" labels={labels} suggestions={[]} />);
}

describe('SalesConciergeWidget session lifecycle', () => {
  beforeEach(() => {
    localStorage.clear();
    // The launcher yields the corner to the cookie banner until consent is
    // decided; these tests exercise the widget after that decision.
    localStorage.setItem(CONSENT_STORAGE_KEY, 'essential');
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('does not create a session when mounted or opened', () => {
    renderWidget();
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: labels.open }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates a session lazily when the first message is sent', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: 'fresh-token' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ response: { answer: 'Hello' } }), { status: 200 }));

    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: labels.open }));
    fireEvent.change(screen.getByPlaceholderText(labels.placeholder), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: labels.send }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/concierge/session');
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe('/api/concierge/chat');
  });

  it('uses a stored session token without creating a new one', async () => {
    localStorage.setItem('reeltor:concierge-session', 'stored-token');
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ response: { answer: 'Welcome back' } }), { status: 200 }),
    );

    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: labels.open }));
    fireEvent.change(screen.getByPlaceholderText(labels.placeholder), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: labels.send }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/concierge/chat');
  });

  it('re-mints a stale stored token once after a 401 and retries the chat once', async () => {
    localStorage.setItem('reeltor:concierge-session', 'stale-token');
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: 'replacement-token' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ response: { answer: 'Recovered' } }), { status: 200 }));

    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: labels.open }));
    fireEvent.change(screen.getByPlaceholderText(labels.placeholder), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: labels.send }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      '/api/concierge/chat',
      '/api/concierge/session',
      '/api/concierge/chat',
    ]);
    expect(localStorage.getItem('reeltor:concierge-session')).toBe('replacement-token');
  });

  it('mints before chatting on the next send when a 401 remint failed', async () => {
    localStorage.setItem('reeltor:concierge-session', 'stale-token');
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: 'recovered-token' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ response: { answer: 'Recovered' } }), { status: 200 }));

    renderWidget();
    fireEvent.click(screen.getByRole('button', { name: labels.open }));
    fireEvent.change(screen.getByPlaceholderText(labels.placeholder), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: labels.send }));
    await screen.findByText(labels.error);

    fireEvent.click(screen.getByRole('button', { name: labels.retry }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      '/api/concierge/chat',
      '/api/concierge/session',
      '/api/concierge/session',
      '/api/concierge/chat',
    ]);
  });
});
