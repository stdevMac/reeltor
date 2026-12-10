// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BookingForm, type BookingLabels } from './BookingForm';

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

// vitest config has globals:false, so testing-library's auto-cleanup (which
// hooks afterEach) isn't registered — unmount between tests explicitly so a
// rendered widget doesn't leak into the next test's `screen`.
afterEach(() => {
  cleanup();
  turnstileProps.current = null;
  document.getElementById('cf-turnstile-script')?.remove();
});

beforeEach(() => {
  turnstileProps.current = null;
});

const labels: BookingLabels = {
  heading: 'Book a viewing',
  requestedTitle: 'Viewing requested',
  heldBody: 'Your viewing is held. The agent will confirm on WhatsApp shortly.',
  heldBodyUntil: 'Your viewing is held until {time}. The agent will confirm on WhatsApp shortly.',
  takenWarning: 'That time just went — please pick another.',
  noSlots: 'No times available right now.',
  slotsLegend: 'Choose a viewing time',
  slotAriaLabel: 'Viewing on {time}',
  nameLabel: 'Name',
  namePlaceholder: 'Your name',
  whatsappLabel: 'WhatsApp number',
  whatsappPlaceholder: 'WhatsApp (+5491155555555)',
  phoneHelp: 'You can paste spaces, dashes, or a local number for this market.',
  phoneError: 'Enter a full international number, e.g. +5491155555555',
  verifying: 'Verifying your browser…',
  verificationHelp: 'If this stays here, refresh the page and try again.',
  verificationFailed: 'We could not verify your browser. Please try again.',
  verificationRetry: 'Try again',
  showMoreSlots: 'Show more times',
  showFewerSlots: 'Show fewer times',
  submitting: 'Requesting…',
  submit: 'Request viewing',
  genericError: 'Something went wrong. Please try again.',
  rateLimited: 'Too many requests right now. Please wait and try again.',
  rateLimitedMinutes:
    'Too many requests right now. Please wait about {minutes} minutes and try again.',
};

const slots = [{ startAt: '2026-06-08T17:00:00Z', endAt: '2026-06-08T17:30:00Z' }];

describe('BookingForm', () => {
  it('explains missing slots and hides the request form', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="en"
        slots={[]}
        timezone="UTC"
        labels={{ ...labels, noSlotsHint: 'Message the agent on WhatsApp.' }}
      />,
    );
    expect(screen.getByText('No times available right now.')).toBeTruthy();
    expect(screen.getByText('Message the agent on WhatsApp.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Request viewing' })).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('renders provided slots', () => {
    const { container } = render(<BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />);
    // The slot time appears in both the day header and the slot button, so
    // assert at least one match rather than a unique one.
    expect(screen.getAllByText(/17:00/).length).toBeGreaterThan(0);
    expect(
      container.firstElementChild?.getAttribute('data-cookie-consent-avoid-bottom'),
    ).toBe('true');
  });

  it('includes the calendar date in repeated weekday slot labels', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="en"
        slots={[
          { startAt: '2026-06-08T17:00:00Z', endAt: '2026-06-08T17:30:00Z' },
          { startAt: '2026-06-15T17:00:00Z', endAt: '2026-06-15T17:30:00Z' },
        ]}
        timezone="UTC"
        labels={labels}
      />,
    );

    expect(screen.getByRole('button', { name: /Viewing on Mon, Jun 8, 17:00/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Viewing on Mon, Jun 15, 17:00/ })).toBeTruthy();
  });

  it('moves the buyer to the contact fields after choosing a slot', () => {
    const scrollIntoView = vi.fn();
    vi.stubGlobal('HTMLElement', HTMLElement);
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    try {
      render(<BookingForm listingId="l1" locale="en" slots={slots} timezone="UTC" labels={labels} />);
      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));

      expect(screen.getByLabelText(labels.nameLabel)).toBe(document.activeElement);
      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
      vi.unstubAllGlobals();
    }
  });

  it('limits the initial slot list and lets the buyer reveal more times', () => {
    const manySlots = Array.from({ length: 14 }, (_, i) => ({
      startAt: `2026-06-08T${String(10 + i).padStart(2, '0')}:00:00Z`,
      endAt: `2026-06-08T${String(10 + i).padStart(2, '0')}:30:00Z`,
    }));

    render(<BookingForm listingId="l1" locale="en" slots={manySlots} timezone="UTC" labels={labels} />);

    expect(screen.queryByRole('button', { name: /Viewing on Mon, Jun 8, 23:00/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: labels.showMoreSlots }));
    expect(screen.getByRole('button', { name: /Viewing on Mon, Jun 8, 23:00/ })).toBeTruthy();
  });

  it('renders the Turnstile challenge when a site key is configured', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="es-AR"
        slots={slots}
        timezone="UTC"
        labels={labels}
        turnstileSiteKey="0xSITEKEY"
        turnstileLang="es"
      />,
    );
    expect(screen.getByTestId('turnstile-field')).toBeTruthy();
    expect(screen.getByText(labels.verifying)).toBeTruthy();
  });

  it('explains why submit stays disabled while browser verification has no token', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="es-AR"
        slots={slots}
        timezone="UTC"
        labels={labels}
        turnstileSiteKey="0xSITEKEY"
        turnstileLang="es"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
    fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
      target: { value: '+5491155555555' },
    });

    expect(screen.getByText(labels.verificationHelp)).toBeTruthy();
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('recovers from Turnstile failure: verifying → error → retry → token', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="es-AR"
        slots={slots}
        timezone="UTC"
        labels={labels}
        turnstileSiteKey="0xSITEKEY"
        turnstileLang="es"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
    fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
      target: { value: '+5491155555555' },
    });

    expect(screen.getByText(labels.verifying)).toBeTruthy();
    expect(turnstileProps.current).toBeTruthy();

    act(() => {
      turnstileProps.current!.onError?.();
    });

    expect(screen.queryByText(labels.verifying)).toBeNull();
    expect(screen.getByText(labels.verificationFailed)).toBeTruthy();
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    const nonceBefore = turnstileProps.current!.resetNonce;
    fireEvent.click(screen.getByRole('button', { name: labels.verificationRetry }));

    expect(screen.getByText(labels.verifying)).toBeTruthy();
    expect(screen.queryByText(labels.verificationFailed)).toBeNull();
    expect(turnstileProps.current!.resetNonce).toBe((nonceBefore ?? 0) + 1);

    act(() => {
      turnstileProps.current!.onToken?.('fresh-token');
    });
    expect((screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.queryByText(labels.verifying)).toBeNull();
  });

  it('omits the Turnstile challenge when no site key is configured', () => {
    render(<BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />);
    expect(screen.queryByTestId('turnstile-field')).toBeNull();
  });

  it('re-enables the submit button and shows an error when the POST rejects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />);
      // Pick the slot, fill name + valid phone so submit is enabled.
      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
      fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
        target: { value: '+5491155555555' },
      });
      const submit = screen.getByRole('button', { name: labels.submit });
      expect((submit as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(submit);
      // After the rejected POST: error message visible and submit re-enabled
      // (not stuck on the 'submitting' label / disabled forever).
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(labels.genericError);
      });
      const submitAfter = screen.getByRole('button', { name: labels.submit });
      expect((submitAfter as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function fillAndSubmit() {
    fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
    fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
      target: { value: '+5491155555555' },
    });
    fireEvent.click(screen.getByRole('button', { name: labels.submit }));
  }

  it('shows a wait message with minutes when the API returns 429 rate_limited', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ ok: false, error: 'rate_limited', retryAfter: 3600 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          'Too many requests right now. Please wait about 60 minutes and try again.',
        );
      });
      expect(screen.getByRole('alert').textContent).not.toContain(labels.genericError);
      const submitAfter = screen.getByRole('button', { name: labels.submit });
      expect((submitAfter as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the generic rate-limit copy when retryAfter is missing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ ok: false, error: 'rate_limited' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(labels.rateLimited);
      });
      expect(screen.getByRole('alert').textContent).not.toContain('{minutes}');
      expect(screen.getByRole('alert').textContent).not.toContain(labels.genericError);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the generic error for non-rate-limit failures like 500', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'server_error' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm listingId="l1" locale="es-AR" slots={slots} timezone="UTC" labels={labels} />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(labels.genericError);
      });
      expect(screen.queryByText(labels.rateLimited)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts formatted local phones and submits normalized E.164', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ heldUntilIso: '2026-06-08T17:30:00Z' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="es-AR"
          market="AR"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
      fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
        target: { value: '11 5555-5555' },
      });

      const submit = screen.getByRole('button', { name: labels.submit });
      expect((submit as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(submit);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string).whatsapp).toBe(
        '+5491155555555',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
