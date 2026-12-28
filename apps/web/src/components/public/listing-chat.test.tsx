// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ListingChat } from './listing-chat';

const turnstileProps = vi.hoisted(() => ({
  current: null as null | {
    onToken?: (token: string | null) => void;
    onError?: () => void;
    resetNonce?: number;
  },
}));

vi.mock('@/components/turnstile-widget', () => ({
  TURNSTILE_DEFAULT_TIMEOUT_MS: 12_000,
  TurnstileField: (props: {
    onToken?: (token: string | null) => void;
    onError?: () => void;
    resetNonce?: number;
  }) => {
    turnstileProps.current = props;
    return <div data-testid="turnstile-field" />;
  },
}));

const LABELS = {
  bubble: 'Ask about this property',
  close: 'Close',
  greeting: "Hi — I'm Ana's AI assistant. Ask me anything about this property.",
  placeholder: 'Type your question...',
  send: 'Send',
  verifying: 'Verifying your browser...',
  verificationFailed: 'We could not verify your browser. Please try again.',
  verificationRetry: 'Try again',
  captureTitle: 'Leave your WhatsApp',
  captureBody: 'Ana will reply personally.',
  continueWa: 'Continue on WhatsApp',
  error: 'Something went wrong — try again.',
  typing: 'Typing…',
  captureNamePlaceholder: 'Your name',
  capturePhonePlaceholder: 'Your WhatsApp number',
  captureSubmit: 'Leave my WhatsApp',
  captureInvalidPhone: "That number doesn't look right.",
  captureKeepAsking: 'Keep asking here',
  aiEnhancedBadge: 'AI-enhanced',
};

function renderChat(overrides: Partial<React.ComponentProps<typeof ListingChat>> = {}) {
  return render(
    <ListingChat
      listingId="11111111-2222-4333-8444-555555555555"
      listingSlug="sunny-2br"
      agentName="Ana"
      waUrl="https://wa.me/5491100000000"
      turnstileSiteKey={null}
      locale="es-AR"
      labels={LABELS}
      {...overrides}
    />,
  );
}

class MockEventSource {
  url: string;
  onerror: ((ev: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
  }
  addEventListener() {}
  removeEventListener() {}
  close() {}
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  turnstileProps.current = null;
  document.getElementById('cf-turnstile-script')?.remove();
});

beforeEach(() => {
  // happy-dom lacks randomUUID by default in some versions; ensure it exists.
  if (!globalThis.crypto?.randomUUID) {
    // @ts-expect-error patch for test env
    globalThis.crypto = { ...globalThis.crypto, randomUUID: () => 'test-uuid-1234' };
  }
  vi.stubGlobal('EventSource', MockEventSource);
  turnstileProps.current = null;
});

describe('ListingChat', () => {
  it('renders closed: only the bubble button with the bubble label', () => {
    renderChat();
    expect(screen.getByText('Ask about this property')).toBeTruthy();
    // The greeting (panel content) is not shown until opened.
    expect(screen.queryByText(LABELS.greeting)).toBeNull();
  });

  it('opens the panel and shows the greeting when the bubble is clicked', () => {
    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    expect(screen.getByText(LABELS.greeting)).toBeTruthy();
    expect(screen.getByPlaceholderText(LABELS.placeholder)).toBeTruthy();
  });

  it('can offset above a mobile sticky CTA bar', () => {
    renderChat({ avoidMobileBottomBar: true });

    const root = screen.getByTestId('listing-chat-root');
    expect(root.getAttribute('data-cookie-consent-avoid-bottom')).toBe('true');
    expect(root.className).toContain(
      '[padding-bottom:calc(6rem+env(safe-area-inset-bottom))]',
    );
    expect(root.className).toContain(
      'md:[padding-bottom:calc(1rem+env(safe-area-inset-bottom))]',
    );
  });

  it('POSTs authoritative listingId to /api/listing-chat and renders the reply', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'It is 2 bedrooms, 80 m².' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));

    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'How many bedrooms?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/listing-chat');
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.sessionId).toBeTruthy();
    expect(body.listingId).toBe('11111111-2222-4333-8444-555555555555');
    expect(body.listingSlug).toBe('sunny-2br');
    expect(body.message).toBe('How many bedrooms?');

    await waitFor(() => expect(screen.getByText('It is 2 bedrooms, 80 m².')).toBeTruthy());
    // The buyer's own message is echoed too.
    expect(screen.getByText('How many bedrooms?')).toBeTruthy();
  });

  it('renders photos returned by the listing-chat API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        reply: 'Here are the photos.',
        photos: [
          {
            id: 'photo-1',
            url: 'https://cdn.test/living.jpg',
            alt: 'Living room',
            isAiEnhanced: true,
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));

    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Can I see photos?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText('Here are the photos.')).toBeTruthy());
    const img = screen.getByAltText('Living room') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://cdn.test/living.jpg');
    expect(screen.getByTestId('chat-photo-strip')).toBeTruthy();
    expect(screen.getByText('AI-enhanced')).toBeTruthy();
  });

  it('with enableReset, "/clear" wipes the conversation back to the greeting without POSTing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'It is 2 bedrooms, 80 m².' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ enableReset: true });
    fireEvent.click(screen.getByText('Ask about this property'));

    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'How many bedrooms?' } });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(screen.getByText('It is 2 bedrooms, 80 m².')).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Reset.
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.click(screen.getByText('Send'));

    // No extra network call, prior turn gone, greeting back.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('How many bedrooms?')).toBeNull();
    expect(screen.queryByText('It is 2 bedrooms, 80 m².')).toBeNull();
    expect(screen.getByText(LABELS.greeting)).toBeTruthy();
    expect(input.value).toBe('');
  });

  it('without enableReset, "/clear" is sent as an ordinary message', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reply: 'ok' }) });
    vi.stubGlobal('fetch', fetchMock);

    renderChat(); // enableReset defaults to false
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.message).toBe('/clear');
  });

  it('quietly shows the remaining reply count when the API returns { reply, remaining }', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'It is 2 bedrooms.', remaining: 3 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'How many bedrooms?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText('It is 2 bedrooms.')).toBeTruthy());
    // The remaining count is surfaced (quietly) somewhere in the panel.
    expect(screen.getByText(/3/)).toBeTruthy();
  });

  it('labels the remaining count when a remainingLabel template is provided (WC-e)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'It is 2 bedrooms.', remaining: 3 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ labels: { ...LABELS, remainingLabel: '{count} left' } });
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'How many bedrooms?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText('It is 2 bedrooms.')).toBeTruthy());
    // The count carries a label now — not a stray context-free integer.
    expect(screen.getByTestId('chat-remaining').textContent).toBe('3 left');
  });

  it('does not render a remaining hint when the API omits remaining', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'It is 2 bedrooms.' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'How many bedrooms?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText('It is 2 bedrooms.')).toBeTruthy());
    expect(screen.queryByTestId('chat-remaining')).toBeNull();
  });

  it('renders the capture card when the API returns { capture: true }', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'I want to visit' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    expect(screen.getByText(LABELS.captureBody)).toBeTruthy();
  });

  it('renders the Continue on WhatsApp link (href=waUrl) on a capture response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'still available?' } });
    fireEvent.click(screen.getByText('Send'));

    const link = (await screen.findByText(LABELS.continueWa)).closest('a');
    expect(link).not.toBeNull();
    const href = link?.getAttribute('href') ?? '';
    // The deep link carries the buyer's pending question so they never retype it.
    expect(href.startsWith('https://wa.me/5491100000000')).toBe(true);
    expect(href).toContain(encodeURIComponent('"still available?"'));
    // …and the [~sessionRef] token, so the WhatsApp runner can adopt this web
    // conversation even when no phone was captured.
    expect(href).toContain(encodeURIComponent('[~'));
  });

  it('renders the Continue on WhatsApp link after a { captured: true } reply', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: "Great — I'll have Ana follow up.", captured: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "I'm Juan, 1133..." } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText("Great — I'll have Ana follow up.")).toBeTruthy());
    const link = screen.getByText(LABELS.continueWa).closest('a');
    const href = link?.getAttribute('href') ?? '';
    expect(href.startsWith('https://wa.me/5491100000000')).toBe(true);
    expect(href).toContain(encodeURIComponent("I'm Juan, 1133..."));
  });

  it('shows the error label and keeps the input text on a network error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'price?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.error)).toBeTruthy());
    // Nothing is lost: the buyer's text stays in the input for a retry.
    expect((screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement).value).toBe('price?');
  });

  it('clears the input immediately and shows the typing dots while a turn is in flight', async () => {
    let resolveFetch: (v: unknown) => void = () => {};
    const fetchMock = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'price?' } });
    fireEvent.click(screen.getByText('Send'));

    // In flight: composer already empty, dots visible.
    expect(input.value).toBe('');
    expect(screen.getByTestId('chat-typing')).toBeTruthy();

    resolveFetch({ ok: true, json: async () => ({ reply: 'USD 1,200/mo.' }) });
    await waitFor(() => expect(screen.getByText('USD 1,200/mo.')).toBeTruthy());
    expect(screen.queryByTestId('chat-typing')).toBeNull();
  });

  it('blocks sending until Turnstile reports a token when a site key is configured', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ turnstileSiteKey: 'site-key-1' });
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'hello?' } });

    const sendButton = screen.getByText('Send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    fireEvent.click(sendButton);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explains why the first chat message is blocked while Turnstile verifies', () => {
    renderChat({ turnstileSiteKey: 'site-key-1' });
    fireEvent.click(screen.getByText('Ask about this property'));

    expect(screen.getByText(LABELS.verifying)).toBeTruthy();
  });

  it('recovers from Turnstile failure: verifying → error → retry → token', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ turnstileSiteKey: 'site-key-1' });
    fireEvent.click(screen.getByText('Ask about this property'));

    expect(screen.getByText(LABELS.verifying)).toBeTruthy();
    expect(screen.queryByText(LABELS.verificationFailed)).toBeNull();
    expect(turnstileProps.current).toBeTruthy();

    // Widget failed to complete (blocked script / domain / timeout).
    act(() => {
      turnstileProps.current!.onError?.();
    });

    expect(screen.queryByText(LABELS.verifying)).toBeNull();
    expect(screen.getByText(LABELS.verificationFailed)).toBeTruthy();
    expect(screen.getByRole('button', { name: LABELS.verificationRetry })).toBeTruthy();

    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'hello?' } });
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(true);

    const nonceBefore = turnstileProps.current!.resetNonce;
    fireEvent.click(screen.getByRole('button', { name: LABELS.verificationRetry }));

    // Retry clears the error, shows verifying again, and bumps resetNonce.
    expect(screen.getByText(LABELS.verifying)).toBeTruthy();
    expect(screen.queryByText(LABELS.verificationFailed)).toBeNull();
    expect(turnstileProps.current!.resetNonce).toBe((nonceBefore ?? 0) + 1);

    // Token arrives after retry — Send unlocks (still no silent skip of verify).
    act(() => {
      turnstileProps.current!.onToken?.('fresh-token');
    });
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(LABELS.verifying)).toBeNull();
    expect(screen.queryByText(LABELS.verificationFailed)).toBeNull();
  });

  it('re-arms Turnstile when the session credential lapses mid-conversation (403)', async () => {
    // The server issues a short-lived credential cookie after one solve. When
    // it expires the next turn 403s — and without re-arming the widget every
    // later message would 403 too, ending the conversation for good.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ reply: 'first' }) })
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'captcha' }) });
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ turnstileSiteKey: 'site-key-1' });
    fireEvent.click(screen.getByText('Ask about this property'));
    act(() => {
      turnstileProps.current!.onToken?.('token-1');
    });

    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'first question' } });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(screen.getByText('first')).toBeTruthy());

    const nonceBefore = turnstileProps.current!.resetNonce ?? 0;
    fireEvent.change(input, { target: { value: 'second question' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // The buyer keeps their text, sees the error, and the widget is re-armed so
    // the retry carries a fresh token instead of 403-ing again.
    await waitFor(() =>
      expect(turnstileProps.current!.resetNonce).toBe(nonceBefore + 1),
    );
    expect(input.value).toBe('second question');
    expect(screen.getByText(LABELS.error)).toBeTruthy();
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(true);

    // Fresh token → the buyer can resend, and this turn carries the token again.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ reply: 'second' }),
    });
    act(() => {
      turnstileProps.current!.onToken?.('token-2');
    });
    expect((screen.getByText('Send') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const retryBody = JSON.parse(
      (fetchMock.mock.calls[2][1] as RequestInit).body as string,
    );
    expect(retryBody.turnstileToken).toBe('token-2');
  });

  it('renders a reply AND the capture card when the API returns both (viewing hold)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        reply: 'Booked tentatively.',
        capture: true,
        captureReason: 'escalated',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText('Booked tentatively.')).toBeTruthy());
    expect(screen.getByText(LABELS.captureTitle)).toBeTruthy();
  });

  it('lets the buyer dismiss an escalated capture card and keep asking', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true, captureReason: 'escalated' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'can we negotiate?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureKeepAsking)).toBeTruthy());
    fireEvent.click(screen.getByText(LABELS.captureKeepAsking));
    // Card gone, composer back.
    expect(screen.queryByText(LABELS.captureTitle)).toBeNull();
    expect(screen.getByPlaceholderText(LABELS.placeholder)).toBeTruthy();
  });

  it('offers no dismiss link on a limit capture (the AI is done for the session)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true, captureReason: 'limit' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'one more?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    expect(screen.queryByText(LABELS.captureKeepAsking)).toBeNull();
  });

  it('submits the in-card contact form to /api/listing-chat/contact and resumes the chat', async () => {
    const fetchMock = vi
      .fn()
      // 1st call: chat turn → capture card
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ capture: true, captureReason: 'escalated' }),
      })
      // 2nd call: contact submit → confirmation
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, reply: 'Done! Ana will reply on WhatsApp.' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'can we negotiate?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(LABELS.captureNamePlaceholder), {
      target: { value: 'Juan' },
    });
    fireEvent.change(screen.getByPlaceholderText(LABELS.capturePhonePlaceholder), {
      target: { value: '11 5555 4444' },
    });
    fireEvent.click(screen.getByText(LABELS.captureSubmit));

    await waitFor(() =>
      expect(screen.getByText('Done! Ana will reply on WhatsApp.')).toBeTruthy(),
    );
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/listing-chat/contact');
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.name).toBe('Juan');
    expect(body.phone).toBe('11 5555 4444');
    expect(body.sessionId).toBeTruthy();
    expect(body.listingId).toBe('11111111-2222-4333-8444-555555555555');
    expect(body.listingSlug).toBe('sunny-2br');
    // Card replaced by the confirmation; composer is usable again.
    expect(screen.queryByText(LABELS.captureTitle)).toBeNull();
    expect(screen.getByPlaceholderText(LABELS.placeholder)).toBeTruthy();
  });

  // Demo CTA reduction: on the demo property the in-card contact FORM is hidden
  // (no human acts on a captured lead), "Keep asking here" becomes the primary
  // action, and a single "Continue on WhatsApp" CTA remains. Real listings keep
  // the form — proven by the absence of the demo prop in the next test.
  it('with demo: hides the contact form, keeps "Keep asking" + a single WhatsApp CTA', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true, captureReason: 'escalated' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat({ demo: true });
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'can we negotiate?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    // The name + WhatsApp-number form inputs are NOT rendered on the demo.
    expect(screen.queryByPlaceholderText(LABELS.captureNamePlaceholder)).toBeNull();
    expect(screen.queryByPlaceholderText(LABELS.capturePhonePlaceholder)).toBeNull();
    // "Keep asking here" is present as the primary action.
    expect(screen.getByText(LABELS.captureKeepAsking)).toBeTruthy();
    // Exactly one "Continue on WhatsApp" CTA.
    expect(screen.getAllByText(LABELS.continueWa)).toHaveLength(1);
  });

  it('without demo: renders the contact form on the capture card (real-listing regression guard)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ capture: true, captureReason: 'escalated' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderChat(); // demo defaults to false
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'can we negotiate?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    // The form inputs ARE present on a real listing.
    expect(screen.getByPlaceholderText(LABELS.captureNamePlaceholder)).toBeTruthy();
    expect(screen.getByPlaceholderText(LABELS.capturePhonePlaceholder)).toBeTruthy();
    expect(screen.getByLabelText(LABELS.captureNamePlaceholder)).toBeTruthy();
    expect(screen.getByLabelText(LABELS.capturePhonePlaceholder)).toBeTruthy();
  });

  it('shows the invalid-phone hint on a 400 from the contact endpoint', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ capture: true, captureReason: 'escalated' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'invalid_phone' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    renderChat();
    fireEvent.click(screen.getByText('Ask about this property'));
    const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'can we negotiate?' } });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(screen.getByText(LABELS.captureTitle)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(LABELS.captureNamePlaceholder), {
      target: { value: 'Juan' },
    });
    fireEvent.change(screen.getByPlaceholderText(LABELS.capturePhonePlaceholder), {
      target: { value: '12345678' },
    });
    fireEvent.click(screen.getByText(LABELS.captureSubmit));

    await waitFor(() => expect(screen.getByText(LABELS.captureInvalidPhone)).toBeTruthy());
    // Card stays so the buyer can correct the number.
    expect(screen.getByText(LABELS.captureTitle)).toBeTruthy();
  });

  describe('accessible dialog lifecycle', () => {
    it('exposes role=dialog with aria-modal and an accessible name when open', () => {
      renderChat();
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(screen.getByText('Ask about this property'));
      const dialog = screen.getByRole('dialog');
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(dialog.getAttribute('aria-label')).toBe(LABELS.bubble);
    });

    it('moves focus into the dialog (composer input) on open', async () => {
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByPlaceholderText(LABELS.placeholder),
        );
      });
    });

    it('closes on Escape and returns focus to the trigger', async () => {
      renderChat();
      const trigger = screen.getByRole('button', { name: LABELS.bubble });
      trigger.focus();
      fireEvent.click(trigger);
      expect(screen.getByRole('dialog')).toBeTruthy();
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(trigger);
      });
    });

    it('closes on Escape after a rerender and restores focus to the original trigger', () => {
      vi.useFakeTimers();
      try {
        const { rerender } = renderChat();
        const trigger = screen.getByRole('button', { name: LABELS.bubble });
        trigger.focus();
        fireEvent.click(trigger);
        vi.runOnlyPendingTimers();

        const updatedLabels = {
          ...LABELS,
          bubble: 'Ask Ana about this home',
          close: 'Close updated chat',
        };
        rerender(
          <ListingChat
            listingId="11111111-2222-4333-8444-555555555555"
            listingSlug="sunny-2br"
            agentName="Ana"
            waUrl="https://wa.me/5491100000000"
            turnstileSiteKey={null}
            locale="en"
            labels={updatedLabels}
          />,
        );

        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        vi.runOnlyPendingTimers();
        expect(document.activeElement).toBe(trigger);
      } finally {
        vi.useRealTimers();
      }
    });

    it('wraps Tab / Shift+Tab within the dialog focusables', async () => {
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      const dialog = screen.getByRole('dialog');
      const input = screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement;
      await waitFor(() => expect(document.activeElement).toBe(input));

      // Focus the last focusable (close button is first; send is last when input empty/disabled).
      // Enable send so it is focusable, then Tab from close wraps to last and Shift+Tab wraps to first.
      const close = screen.getByRole('button', { name: LABELS.close });
      close.focus();
      expect(document.activeElement).toBe(close);

      // Shift+Tab on first focusable wraps to last focusable inside the dialog.
      fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(close);

      // Tab from last focusable wraps back to first.
      const last = document.activeElement as HTMLElement;
      fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: false });
      // After wrap, focus should stay inside dialog.
      expect(dialog.contains(document.activeElement)).toBe(true);
      void last;
    });

    it('still opens under prefers-reduced-motion', () => {
      const matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      vi.stubGlobal('matchMedia', matchMedia);

      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByPlaceholderText(LABELS.placeholder)).toBeTruthy();
    });
  });

  describe('conversion upgrades & channel-neutral capture', () => {
    it('opens the dialog when reeltor:open-listing-chat event is dispatched', () => {
      renderChat();
      expect(screen.queryByRole('dialog')).toBeNull();

      act(() => {
        window.dispatchEvent(new CustomEvent('reeltor:open-listing-chat'));
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByText(LABELS.greeting)).toBeTruthy();

      // Dispatching again keeps it open instead of toggling closed.
      act(() => {
        window.dispatchEvent(new CustomEvent('reeltor:open-listing-chat'));
      });
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    it('uses channel-neutral capture labels when waUrl is null and falls back safely when omitted', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ capture: true, captureReason: 'escalated' }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const { unmount } = renderChat({
        waUrl: null,
        labels: {
          ...LABELS,
          captureTitleNoWa: 'Leave your phone number',
          capturePhonePlaceholderNoWa: 'Your phone number',
          captureSubmitNoWa: 'Send my contact',
        },
      });
      fireEvent.click(screen.getByText('Ask about this property'));
      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: 'hello' },
      });
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() =>
        expect(screen.getByText('Leave your phone number')).toBeTruthy(),
      );
      expect(screen.getByPlaceholderText('Your phone number')).toBeTruthy();
      expect(screen.getByText('Send my contact')).toBeTruthy();
      expect(screen.queryByText(LABELS.continueWa)).toBeNull();

      unmount();

      // Safe fallback to existing labels.* when NoWa keys are omitted.
      renderChat({ waUrl: null });
      fireEvent.click(screen.getByText('Ask about this property'));
      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: 'hello' },
      });
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() =>
        expect(screen.getByText(LABELS.captureTitle)).toBeTruthy(),
      );
      expect(screen.getByPlaceholderText(LABELS.capturePhonePlaceholder)).toBeTruthy();
      expect(screen.getByText(LABELS.captureSubmit)).toBeTruthy();
    });

    it('renders 3 suggested quick-reply chips on initial greeting and sends directly when !needsToken', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ reply: 'Yes, it is still available.' }),
      });
      vi.stubGlobal('fetch', fetchMock);

      renderChat({
        labels: {
          ...LABELS,
          quickPrompts: ['Still available?', 'Monthly fees?', 'Book a viewing?'],
        },
      });
      fireEvent.click(screen.getByText('Ask about this property'));

      const container = screen.getByTestId('chat-quick-prompts');
      expect(container.querySelectorAll('button')).toHaveLength(3);

      fireEvent.click(screen.getByRole('button', { name: 'Still available?' }));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
      expect(body.message).toBe('Still available?');
      await waitFor(() =>
        expect(screen.getByText('Yes, it is still available.')).toBeTruthy(),
      );
      expect(screen.queryByTestId('chat-quick-prompts')).toBeNull();
    });

    it('populates input instead of sending when tapping a quick-reply chip while needsToken', () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      renderChat({
        turnstileSiteKey: 'site-key-1',
        locale: 'en',
      });
      fireEvent.click(screen.getByText('Ask about this property'));

      const container = screen.getByTestId('chat-quick-prompts');
      const firstChip = container.querySelector('button')!;
      fireEvent.click(firstChip);

      expect(fetchMock).not.toHaveBeenCalled();
      expect((screen.getByPlaceholderText(LABELS.placeholder) as HTMLInputElement).value).toBe(
        firstChip.textContent,
      );
    });

    it('renders clickable offeredSlots pills under the AI bubble and submits slot index on click', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            reply: 'Here are some times you can visit:\n1. Tue 10:00\n2. Wed 14:00',
            offeredSlots: [
              { index: 1, startAt: '2026-12-15T13:00:00.000Z', label: 'Tue 10:00' },
              { index: 2, startAt: '2026-12-16T17:00:00.000Z', label: 'Wed 14:00' },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            reply: 'Booked tentatively.',
            capture: true,
            captureReason: 'escalated',
          }),
        });
      vi.stubGlobal('fetch', fetchMock);

      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: 'Can I visit?' },
      });
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() => expect(screen.getByTestId('chat-offered-slots')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Wed 14:00' }));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
      expect(secondBody.message).toBe('2');
      await waitFor(() => expect(screen.getByText('Booked tentatively.')).toBeTruthy());
    });

    it('fires contact_open and wa_click beacons respecting consent, 1h dedupe, and demo mode', async () => {
      window.localStorage.setItem('cookie_consent', 'all');
      const sendBeaconMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(navigator, 'sendBeacon', {
        value: sendBeaconMock,
        configurable: true,
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ capture: true }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const { unmount } = renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(sendBeaconMock.mock.calls[0]![0]).toBe(
        '/api/listings/11111111-2222-4333-8444-555555555555/track',
      );
      expect(window.localStorage.getItem('reeltor:contact_open:11111111-2222-4333-8444-555555555555')).toBeTruthy();

      // Close and reopen within 1h → deduped (still 1 call).
      fireEvent.click(screen.getByRole('button', { name: LABELS.close }));
      fireEvent.click(screen.getByText('Ask about this property'));
      expect(sendBeaconMock).toHaveBeenCalledTimes(1);

      // Trigger capture card and click Continue on WhatsApp → fires wa_click.
      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: 'hello' },
      });
      fireEvent.click(screen.getByText('Send'));
      const waLink = await screen.findByText(LABELS.continueWa);
      fireEvent.click(waLink);
      expect(sendBeaconMock).toHaveBeenCalledTimes(2);
      expect(window.localStorage.getItem('reeltor:wa_click:11111111-2222-4333-8444-555555555555')).toBeTruthy();

      unmount();
      window.localStorage.clear();
      sendBeaconMock.mockClear();

      // In demo mode, even with consent='all', no beacons fire.
      window.localStorage.setItem('cookie_consent', 'all');
      renderChat({ demo: true });
      fireEvent.click(screen.getByText('Ask about this property'));
      expect(sendBeaconMock).not.toHaveBeenCalled();

      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: 'hello' },
      });
      fireEvent.click(screen.getByText('Send'));
      const demoWaLink = await screen.findByText(LABELS.continueWa);
      fireEvent.click(demoWaLink);
      expect(sendBeaconMock).not.toHaveBeenCalled();
    });
  });

  describe('live transcript', () => {
    class LiveEventSource extends MockEventSource {
      static last: LiveEventSource;
      handlers: Record<string, (evt: MessageEvent) => void> = {};
      constructor(url: string) {
        super(url);
        LiveEventSource.last = this;
      }
      override addEventListener(type?: string, cb?: (evt: MessageEvent) => void) {
        if (type && cb) this.handlers[type] = cb;
      }
      push(dto: Record<string, unknown>) {
        this.handlers.message!({ data: JSON.stringify(dto) } as MessageEvent);
      }
    }

    async function ask(text: string) {
      fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
        target: { value: text },
      });
      fireEvent.click(screen.getByText('Send'));
    }

    it('adopts server ids so repeated turns are never drawn twice', async () => {
      vi.stubGlobal('EventSource', LiveEventSource);
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ reply: 'uno' }) })
          .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ reply: 'dos' }) }),
      );
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      await ask('first');
      await waitFor(() => expect(screen.getByText('uno')).toBeTruthy());
      await ask('second');
      await waitFor(() => expect(screen.getByText('dos')).toBeTruthy());
      act(() => {
        const es = LiveEventSource.last;
        es.push({ id: 'a', direction: 'in', bodyText: 'first' });
        es.push({ id: 'b', direction: 'out', bodyText: 'uno' });
        es.push({ id: 'c', direction: 'in', bodyText: 'second' });
        es.push({ id: 'd', direction: 'out', bodyText: 'dos' });
      });
      for (const text of ['first', 'uno', 'second', 'dos']) {
        expect(screen.getAllByText(text)).toHaveLength(1);
      }
    });

    it('makes links clickable in replies and live messages, not in what the visitor typed', async () => {
      vi.stubGlobal('EventSource', LiveEventSource);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ reply: 'Cancel here: https://a.test/en/vi/reply' }),
        }),
      );
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      await ask('https://a.test/typed');
      await waitFor(() => expect(screen.getByRole('link', { name: 'https://a.test/en/vi/reply' })).toBeTruthy());
      act(() => {
        const es = LiveEventSource.last;
        es.push({ id: 'n', direction: 'out', source: 'web_chat', bodyText: 'See https://a.test/en/vi/notice.' });
        es.push({ id: 'm', direction: 'out', source: 'manual_agent', bodyText: 'Look: https://a.test/agent' });
      });
      expect(screen.getByRole('link', { name: 'https://a.test/en/vi/notice' })).toBeTruthy();
      expect(screen.getByRole('link', { name: 'https://a.test/agent' })).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'https://a.test/typed' })).toBeNull();
    });

    it('keeps an agent message that arrives while a failing turn is in flight', async () => {
      vi.stubGlobal('EventSource', LiveEventSource);
      let fail!: (e: Error) => void;
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise((_, reject) => (fail = reject))),
      );
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      await ask('lost question');
      act(() => {
        LiveEventSource.last.push({
          id: 'x',
          direction: 'out',
          source: 'manual_agent',
          bodyText: 'Hola, soy Ana',
        });
      });
      await act(async () => fail(new Error('offline')));
      expect(screen.getByText('Hola, soy Ana')).toBeTruthy();
      expect(screen.queryByText('lost question')).toBeNull();
    });

    it('mints a UUID session id when crypto.randomUUID is unavailable (plain http)', async () => {
      const real = globalThis.crypto;
      vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, status: 200, json: async () => ({ reply: 'ok' }) });
      vi.stubGlobal('fetch', fetchMock);
      renderChat();
      fireEvent.click(screen.getByText('Ask about this property'));
      await ask('hola');
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
      expect(body.sessionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    });
  });
});
