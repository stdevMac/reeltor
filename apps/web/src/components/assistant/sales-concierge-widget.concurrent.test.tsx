// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({ usePathname: () => '/en/pricing' }));
vi.mock('@/lib/assistant/analytics-client', () => ({ trackAssistantEvent: vi.fn() }));
vi.mock('@/components/assistant/chat-shell', () => ({
  ChatShell: ({ onSend }: { onSend: (message: string) => Promise<unknown> }) => (
    <button type="button" onClick={() => void Promise.all([onSend('one'), onSend('two')])}>
      Send together
    </button>
  ),
}));

import { SalesConciergeWidget } from './sales-concierge-widget';
import { CONSENT_STORAGE_KEY } from '@/lib/consent';

describe('SalesConciergeWidget concurrent session creation', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(CONSENT_STORAGE_KEY, 'essential');
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shares one in-flight session request between simultaneous first sends', async () => {
    let resolveSession!: (response: Response) => void;
    const sessionResponse = new Promise<Response>((resolve) => {
      resolveSession = resolve;
    });
    vi.mocked(fetch)
      .mockReturnValueOnce(sessionResponse)
      .mockResolvedValueOnce(new Response(JSON.stringify({ response: { answer: 'One' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ response: { answer: 'Two' } }), { status: 200 }));

    render(
      <SalesConciergeWidget
        locale="en"
        labels={{
          open: 'Open', close: 'Close', placeholder: 'Ask', send: 'Send',
          typing: 'Typing', error: 'Error', retry: 'Retry', aiDisclosure: 'AI',
        }}
        suggestions={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send together' }));
    expect(fetch).toHaveBeenCalledTimes(1);

    resolveSession(new Response(JSON.stringify({ sessionToken: 'shared-token' }), { status: 200 }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/concierge/session')).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/concierge/chat')).toHaveLength(2);
  });

  it('shares one replacement session when simultaneous sends both receive 401', async () => {
    localStorage.setItem('reeltor:concierge-session', 'stale-token');
    let chatCalls = 0;
    let resolveSession!: (response: Response) => void;
    const sessionResponse = new Promise<Response>((resolve) => {
      resolveSession = resolve;
    });
    vi.mocked(fetch).mockImplementation((url) => {
      if (url === '/api/concierge/session') {
        return sessionResponse;
      }
      chatCalls += 1;
      if (chatCalls <= 2) return Promise.resolve(new Response(null, { status: 401 }));
      return Promise.resolve(
        new Response(JSON.stringify({ response: { answer: 'Recovered' } }), { status: 200 }),
      );
    });

    render(
      <SalesConciergeWidget
        locale="en"
        labels={{
          open: 'Open', close: 'Close', placeholder: 'Ask', send: 'Send',
          typing: 'Typing', error: 'Error', retry: 'Retry', aiDisclosure: 'AI',
        }}
        suggestions={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send together' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    resolveSession(new Response(JSON.stringify({ sessionToken: 'replacement-token' }), { status: 200 }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/concierge/session')).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/concierge/chat')).toHaveLength(4);
  });

  it('reuses a replacement token when a second stale-token 401 arrives later', async () => {
    localStorage.setItem('reeltor:concierge-session', 'stale-token');
    let resolveDelayed401!: (response: Response) => void;
    const delayed401 = new Promise<Response>((resolve) => {
      resolveDelayed401 = resolve;
    });
    let sessionCalls = 0;
    let oneCalls = 0;
    let twoCalls = 0;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (url === '/api/concierge/session') {
        sessionCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ sessionToken: 'replacement-token' }), { status: 200 }),
        );
      }
      const message = JSON.parse(String(init?.body)).message as string;
      if (message === 'one') {
        oneCalls += 1;
        if (oneCalls === 1) return Promise.resolve(new Response(null, { status: 401 }));
        resolveDelayed401(new Response(null, { status: 401 }));
        return Promise.resolve(
          new Response(JSON.stringify({ response: { answer: 'One recovered' } }), { status: 200 }),
        );
      }
      twoCalls += 1;
      if (twoCalls === 1) return delayed401;
      return Promise.resolve(
        new Response(JSON.stringify({ response: { answer: 'Two recovered' } }), { status: 200 }),
      );
    });

    render(
      <SalesConciergeWidget
        locale="en"
        labels={{
          open: 'Open', close: 'Close', placeholder: 'Ask', send: 'Send',
          typing: 'Typing', error: 'Error', retry: 'Retry', aiDisclosure: 'AI',
        }}
        suggestions={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send together' }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    expect(sessionCalls).toBe(1);
    expect(oneCalls).toBe(2);
    expect(twoCalls).toBe(2);
    expect(localStorage.getItem('reeltor:concierge-session')).toBe('replacement-token');
  });
});
