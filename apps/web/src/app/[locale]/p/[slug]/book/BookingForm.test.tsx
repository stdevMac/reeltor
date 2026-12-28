// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  DEFAULT_PUBLIC_INSTANCE_CONFIG,
  InstanceProvider,
} from '@/components/instance-provider';
import { BookingForm, type BookingLabels } from './BookingForm';

const turnstileProps = vi.hoisted(() => ({
  current: null as null | {
    onToken?: (token: string | null) => void;
    onError?: () => void;
    resetNonce?: number;
  },
}));

const altchaProps = vi.hoisted(() => ({
  current: null as null | {
    locale?: string;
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

vi.mock('@/components/altcha-widget', () => ({
  AltchaField: (props: {
    locale?: string;
    onToken: (token: string | null) => void;
    onError?: () => void;
    resetNonce?: number;
  }) => {
    altchaProps.current = props;
    return <div data-testid="altcha-widget" />;
  },
}));

afterEach(() => {
  cleanup();
  turnstileProps.current = null;
  altchaProps.current = null;
  document.getElementById('cf-turnstile-script')?.remove();
});

beforeEach(() => {
  turnstileProps.current = null;
  altchaProps.current = null;
});

const labels: BookingLabels = {
  heading: 'Book a viewing',
  requestedTitle: 'Viewing requested',
  heldBody: 'Your viewing is held. The agent will confirm on WhatsApp shortly.',
  heldBodyUntil:
    'Your viewing is held until {time}. The agent will confirm on WhatsApp shortly.',
  heldBodyNeutral: 'Your viewing is held. The agent will confirm shortly.',
  heldBodyUntilNeutral:
    'Your viewing is held until {time}. The agent will confirm shortly.',
  takenWarning: 'That time just went — please pick another.',
  noSlots: 'No times available right now.',
  requestTimeTitle: 'Request a viewing time',
  requestTimeHint: 'Share when works best for you and the agent will confirm directly.',
  preferredTimeLabel: 'Preferred day & time',
  preferredTimePlaceholder: 'e.g. Tomorrow afternoon',
  requestTimeSubmit: 'Send viewing request',
  requestTimeSuccessTitle: 'Request sent',
  requestTimeSuccessBody:
    'We shared your preferred time ({time}) with the agent. They will confirm shortly.',
  whatsappCta: 'Message on WhatsApp',
  backToListing: 'Back to listing',
  confirmedSlotLabel: 'Selected time',
  addToGoogleCalendar: 'Add to Google Calendar',
  downloadIcs: 'Download .ics',
  viewingEventTitle: 'Property viewing',
  manageViewingLink: 'Manage or cancel viewing',
  slotsLegend: 'Choose a viewing time',
  slotAriaLabel: 'Viewing on {time}',
  nameLabel: 'Name',
  namePlaceholder: 'Your name',
  whatsappLabel: 'WhatsApp number',
  whatsappPlaceholder: 'WhatsApp (+5491155555555)',
  phoneLabel: 'Phone number',
  phonePlaceholder: 'Phone (+5491155555555)',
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
  errorTooManyHolds: 'You already have the maximum number of pending viewing requests.',
  errorAgentHoldsFull: 'This agent calendar is temporarily full.',
  rateLimited: 'Too many requests right now. Please wait and try again.',
  rateLimitedMinutes:
    'Too many requests right now. Please wait about {minutes} minutes and try again.',
};

const slots = [
  { startAt: '2026-06-08T17:00:00Z', endAt: '2026-06-08T17:30:00Z' },
];

describe('BookingForm', () => {
  it('renders a "Request a viewing time" fallback form and optional WhatsApp CTA when slots are empty', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, conversationId: 'conv-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="en"
          slots={[]}
          timezone="UTC"
          waUrl="https://wa.me/5491155555555?text=Hi"
          backToListingHref="/en/p/palermo"
          labels={labels}
        />,
      );

      expect(screen.getByText('Request a viewing time')).toBeTruthy();
      const waLink = screen.getByRole('link', { name: 'Message on WhatsApp' });
      expect(waLink.getAttribute('href')).toBe(
        'https://wa.me/5491155555555?text=Hi',
      );

      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
        target: { value: '+5491155555555' },
      });
      fireEvent.change(screen.getByLabelText('Preferred day & time'), {
        target: { value: 'Friday after 17:00' },
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Send viewing request' }),
      );

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        '/api/listings/l1/viewing-request',
      );
      const sentBody = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string);
      expect(sentBody).toMatchObject({
        name: 'Ana',
        phone: '+5491155555555',
        preferredTime: 'Friday after 17:00',
        locale: 'en',
      });

      await waitFor(() => {
        expect(screen.getByText('Request sent')).toBeTruthy();
      });
      expect(
        screen.getByText(/Friday after 17:00/),
      ).toBeTruthy();
      expect(
        screen.getByRole('link', { name: 'Back to listing' }).getAttribute('href'),
      ).toBe('/en/p/palermo');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses channel-neutral copy when waUrl is absent and WhatsApp copy when waUrl is present', () => {
    const { rerender } = render(
      <BookingForm
        listingId="l1"
        locale="en"
        slots={slots}
        timezone="UTC"
        labels={labels}
      />,
    );
    expect(screen.getByLabelText('Phone number')).toBeTruthy();
    expect(screen.queryByLabelText('WhatsApp number')).toBeNull();

    rerender(
      <BookingForm
        listingId="l1"
        locale="en"
        slots={slots}
        timezone="UTC"
        waUrl="https://wa.me/5491155555555"
        labels={labels}
      />,
    );
    expect(screen.getByLabelText('WhatsApp number')).toBeTruthy();
  });

  it('renders provided slots', () => {
    const { container } = render(
      <BookingForm
        listingId="l1"
        locale="es-AR"
        slots={slots}
        timezone="UTC"
        labels={labels}
      />,
    );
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

    expect(
      screen.getByRole('button', { name: /Viewing on Mon, Jun 8, 17:00/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Viewing on Mon, Jun 15, 17:00/ }),
    ).toBeTruthy();
  });

  it('moves the buyer to the contact fields after choosing a slot', () => {
    const scrollIntoView = vi.fn();
    vi.stubGlobal('HTMLElement', HTMLElement);
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    try {
      render(
        <BookingForm
          listingId="l1"
          locale="en"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));

      expect(screen.getByLabelText(labels.nameLabel)).toBe(
        document.activeElement,
      );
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

    render(
      <BookingForm
        listingId="l1"
        locale="en"
        slots={manySlots}
        timezone="UTC"
        labels={labels}
      />,
    );

    expect(
      screen.queryByRole('button', { name: /Viewing on Mon, Jun 8, 23:00/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: labels.showMoreSlots }));
    expect(
      screen.getByRole('button', { name: /Viewing on Mon, Jun 8, 23:00/ }),
    ).toBeTruthy();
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

  it('mounts AltchaField from useInstanceConfig and submits captchaToken', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        viewingId: 'v-1',
        startAtIso: '2026-06-08T17:00:00Z',
        endAtIso: '2026-06-08T17:30:00Z',
        heldUntilIso: '2026-06-08T18:00:00Z',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <InstanceProvider
          config={{
            ...DEFAULT_PUBLIC_INSTANCE_CONFIG,
            captcha: { provider: 'altcha' },
          }}
        >
          <BookingForm
            listingId="l1"
            locale="en"
            slots={slots}
            timezone="UTC"
            labels={labels}
          />
        </InstanceProvider>,
      );

      expect(screen.getByTestId('altcha-widget')).toBeTruthy();
      expect(screen.queryByTestId('turnstile-field')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(screen.getByLabelText('Phone number'), {
        target: { value: '+5491155555555' },
      });

      const submitBtn = screen.getByRole('button', {
        name: labels.submit,
      }) as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(true);

      act(() => {
        altchaProps.current!.onToken?.('altcha-pow-token');
      });

      expect(submitBtn.disabled).toBe(false);
      fireEvent.click(submitBtn);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string);
      expect(body.captchaToken).toBe('altcha-pow-token');
    } finally {
      vi.unstubAllGlobals();
    }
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
    fireEvent.change(screen.getByLabelText(labels.nameLabel), {
      target: { value: 'Ana' },
    });
    fireEvent.change(screen.getByLabelText('Phone number'), {
      target: { value: '+5491155555555' },
    });

    expect(screen.getByText(labels.verificationHelp)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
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
    fireEvent.change(screen.getByLabelText(labels.nameLabel), {
      target: { value: 'Ana' },
    });
    fireEvent.change(screen.getByLabelText('Phone number'), {
      target: { value: '+5491155555555' },
    });

    expect(screen.getByText(labels.verifying)).toBeTruthy();
    expect(turnstileProps.current).toBeTruthy();

    act(() => {
      turnstileProps.current!.onError?.();
    });

    expect(screen.queryByText(labels.verifying)).toBeNull();
    expect(screen.getByText(labels.verificationFailed)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    const nonceBefore = turnstileProps.current!.resetNonce;
    fireEvent.click(
      screen.getByRole('button', { name: labels.verificationRetry }),
    );

    expect(screen.getByText(labels.verifying)).toBeTruthy();
    expect(screen.queryByText(labels.verificationFailed)).toBeNull();
    expect(turnstileProps.current!.resetNonce).toBe((nonceBefore ?? 0) + 1);

    act(() => {
      turnstileProps.current!.onToken?.('fresh-token');
    });
    expect(
      (screen.getByRole('button', { name: labels.submit }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.queryByText(labels.verifying)).toBeNull();
  });

  it('omits the Turnstile challenge when no site key is configured', () => {
    render(
      <BookingForm
        listingId="l1"
        locale="es-AR"
        slots={slots}
        timezone="UTC"
        labels={labels}
      />,
    );
    expect(screen.queryByTestId('turnstile-field')).toBeNull();
  });

  it('promises no WhatsApp message to a number that said STOP', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true, viewingId: 'v-1', startAtIso: '2026-06-08T17:00:00Z', endAtIso: '2026-06-08T17:30:00Z', noMessages: true,
      }),
    }));
    try {
      render(
        <BookingForm
          listingId="l1" locale="en" slots={slots} timezone="UTC" waUrl="https://wa.me/5491155555555"
          labels={{ ...labels, heldBody: 'on WhatsApp', heldBodyNeutral: 'neutral' }}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), { target: { value: 'Ana' } });
      fireEvent.change(screen.getByLabelText(labels.whatsappLabel), { target: { value: '+5491155555555' } });
      fireEvent.click(screen.getByRole('button', { name: labels.submit }));
      expect(await screen.findByText('neutral')).toBeTruthy();
      expect(screen.queryByText('on WhatsApp')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows confirmed slot, property summary, calendar links, WhatsApp CTA, and back link after booking', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        viewingId: 'v-99',
        startAtIso: '2026-06-08T17:00:00Z',
        endAtIso: '2026-06-08T17:30:00Z',
        heldUntilIso: '2026-06-08T18:00:00Z',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="en"
          slots={slots}
          timezone="UTC"
          waUrl="https://wa.me/5491155555555"
          backToListingHref="/en/p/palermo-loft"
          propertySummary={{
            title: '2BR Loft · Palermo',
            priceText: 'USD 240,000',
            operationLabel: 'Sale',
          }}
          labels={labels}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(screen.getByLabelText(labels.whatsappLabel), {
        target: { value: '+5491155555555' },
      });
      fireEvent.click(screen.getByRole('button', { name: labels.submit }));

      await waitFor(() => {
        expect(screen.getByText(labels.requestedTitle)).toBeTruthy();
      });

      expect(screen.getByText('2BR Loft · Palermo')).toBeTruthy();
      expect(screen.getByText('Sale · USD 240,000')).toBeTruthy();
      expect(screen.getByText(/Mon, Jun 8, 17:00/)).toBeTruthy();

      const gcalLink = screen.getByRole('link', {
        name: 'Add to Google Calendar',
      });
      expect(gcalLink.getAttribute('href')).toContain(
        'https://calendar.google.com/calendar/render',
      );
      const icsLink = screen.getByRole('link', { name: 'Download .ics' });
      expect(icsLink.getAttribute('href')).toContain('data:text/calendar');
      expect(icsLink.getAttribute('download')).toBe('viewing.ics');
      expect(
        screen.getByRole('link', { name: 'Message on WhatsApp' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('link', { name: 'Back to listing' }).getAttribute('href'),
      ).toBe('/en/p/palermo-loft');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('re-enables the submit button and shows an error when the POST rejects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="es-AR"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(screen.getByLabelText('Phone number'), {
        target: { value: '+5491155555555' },
      });
      const submit = screen.getByRole('button', { name: labels.submit });
      expect((submit as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(submit);
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          labels.genericError,
        );
      });
      const submitAfter = screen.getByRole('button', { name: labels.submit });
      expect((submitAfter as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function fillAndSubmit(phoneLabel = 'Phone number') {
    fireEvent.click(screen.getByRole('button', { name: /Viewing on/ }));
    fireEvent.change(screen.getByLabelText(labels.nameLabel), {
      target: { value: 'Ana' },
    });
    fireEvent.change(screen.getByLabelText(phoneLabel), {
      target: { value: '+5491155555555' },
    });
    fireEvent.click(screen.getByRole('button', { name: labels.submit }));
  }

  it('maps buyer_holds_full, too_many_holds and agent_holds_full to specific errors', async () => {
    const cases: Array<[number, string, string]> = [
      [409, 'buyer_holds_full', labels.errorTooManyHolds!],
      [429, 'too_many_holds', labels.errorTooManyHolds!],
      [429, 'agent_holds_full', labels.errorAgentHoldsFull!],
    ];

    for (const [status, code, expected] of cases) {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({ ok: false, error: code }),
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        render(
          <BookingForm
            listingId="l1"
            locale="en"
            slots={slots}
            timezone="UTC"
            labels={labels}
          />,
        );
        fillAndSubmit();
        await waitFor(() => {
          expect(screen.getByRole('alert').textContent).toContain(expected);
        });
        expect(screen.getByRole('alert').textContent).not.toContain(
          labels.genericError,
        );
      } finally {
        cleanup();
        vi.unstubAllGlobals();
      }
    }
  });

  it('shows a wait message with minutes when the API returns 429 rate_limited', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({
        ok: false,
        error: 'rate_limited',
        retryAfter: 3600,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="es-AR"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          'Too many requests right now. Please wait about 60 minutes and try again.',
        );
      });
      expect(screen.getByRole('alert').textContent).not.toContain(
        labels.genericError,
      );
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
        <BookingForm
          listingId="l1"
          locale="es-AR"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          labels.rateLimited,
        );
      });
      expect(screen.getByRole('alert').textContent).not.toContain('{minutes}');
      expect(screen.getByRole('alert').textContent).not.toContain(
        labels.genericError,
      );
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
        <BookingForm
          listingId="l1"
          locale="es-AR"
          slots={slots}
          timezone="UTC"
          labels={labels}
        />,
      );
      fillAndSubmit();

      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          labels.genericError,
        );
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
      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(screen.getByLabelText('Phone number'), {
        target: { value: '11 5555-5555' },
      });

      const submit = screen.getByRole('button', { name: labels.submit });
      expect((submit as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(submit);

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(
        JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string).whatsapp,
      ).toBe('+5491155555555');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the other slots when the refresh after a taken slot fails', async () => {
    const two = [
      { startAt: '2026-06-08T17:00:00Z', endAt: '2026-06-08T17:30:00Z' },
      { startAt: '2026-06-08T18:00:00Z', endAt: '2026-06-08T18:30:00Z' },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ error: 'slot_taken' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ error: 'rate_limited' }),
      });
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(
        <BookingForm
          listingId="l1"
          locale="en"
          slots={two}
          timezone="America/Argentina/Buenos_Aires"
          labels={labels}
        />,
      );
      // Times are the agent's, so the zone is named next to them.
      expect(screen.getByText('Buenos Aires (GMT-3)')).toBeTruthy();
      fireEvent.click(screen.getAllByRole('button', { name: /Viewing on/ })[0]!);
      fireEvent.change(screen.getByLabelText(labels.nameLabel), {
        target: { value: 'Ana' },
      });
      fireEvent.change(document.getElementById('booking-whatsapp')!, {
        target: { value: '+5491155555555' },
      });
      fireEvent.click(screen.getByRole('button', { name: labels.submit }));
      await waitFor(() => expect(screen.getByText(labels.takenWarning)).toBeTruthy());
      expect(screen.getAllByRole('button', { name: /Viewing on/ })).toHaveLength(1);
      expect(screen.getByText('15:00')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
