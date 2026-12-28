// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('framer-motion', async (importOriginal) => {
  const mod = await importOriginal<typeof import('framer-motion')>();
  return { ...mod, useReducedMotion: () => true };
});

import { InterviewChat } from './interview-chat';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const labels = {
  title: 'Setup interview',
  intro: 'Set up your market.',
  nameLabel: 'Your name',
  nameQ: "First, what's your name?",
  aiName: 'Assistant name (optional)',
  aiNamePlaceholder: 'Sofia',
  aiNameHint: 'Buyers see this name when the assistant introduces itself.',
  focusQ: 'What do you focus on?',
  focusBuyer: 'Helping buyers',
  focusListing: 'Listing & selling',
  focusBoth: 'Both',
  specialtyLabel: 'Specialty',
  specialtyHelp: 'Optional. Helps the AI sound focused.',
  specialtyPlaceholder: 'Apartments, houses (optional)',
  cityLabel: 'City or neighborhoods',
  whereQ: 'Where do you work?',
  wherePlaceholder: 'City or neighborhoods',
  langQ: 'Which languages?',
  phoneLabel: 'WhatsApp for agent alerts',
  phoneHelp: 'Use an international or local WhatsApp number.',
  phoneQ: 'Optional phone?',
  phonePlaceholder: '+5491133334444',
  phoneSkip: 'Skip for now',
  listingLabel: 'Listing URL',
  listingHelp: 'Optional listing URL.',
  listingQ: 'Got a listing handy?',
  listingPlaceholder: 'https://...',
  listingSkip: "I'll add one later",
  wowTitle: 'Done',
  wowSubtitle: 'Sample video.',
  wowCta: 'Continue to billing',
  wowCtaPaid: 'Create your first listing',
  wowCtaImported: 'Review your imported listing',
  wowCtaTeam: 'Set up your Team',
  wowCtaViewer: 'Browse your team listings',
  next: 'Continue',
  back: 'Back',
  saving: 'Saving...',
  error: 'Something went wrong. Please try again.',
  errorInvalidName: 'That name is too short.',
  errorInvalidCity: 'Tell us where you work.',
  errorInvalidPhone: 'That WhatsApp number does not look right.',
  errorInvalidListing: 'That listing link does not look right.',
  errorSlugTaken: 'That public address is taken.',
  errorViewerReadOnly: 'Your team access is read only.',
  errorUnauthorized: 'Your session expired.',
};

const marketLabels = {
  AR: 'Argentina',
  BR: 'Brazil',
  UAE: 'UAE',
  US: 'United States',
  MX: 'Mexico',
  ES: 'Spain',
  UK: 'United Kingdom',
} as const;

type ChatProps = Parameters<typeof InterviewChat>[0];

function renderChat(overrides: Partial<ChatProps> = {}) {
  const props: ChatProps = {
    locale: 'es-AR',
    userId: 'test-user',
    initial: null,
    labels,
    marketLabels,
    sampleVideoUrl: null,
    paid: false,
    viewer: false,
    billingHref: '/es-AR/app/billing',
    listingsNewHref: '/es-AR/app/listings/new',
    companyListingsHref: '/es-AR/app/listings/company',
    action: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
  return { ...render(<InterviewChat {...props} />), props };
}

/** The component's own restore path (draftKey is `reeltor.interview.v2.<id>`). */
function seedDraft(userId: string, draft: Record<string, unknown>) {
  window.localStorage.setItem(`reeltor.interview.v2.${userId}`, JSON.stringify(draft));
}

const filledProfile = {
  displayName: 'Ana Robles',
  focus: 'both' as const,
  specialty: null,
  city: 'Buenos Aires',
  languages: ['es-AR'],
  personalWhatsappE164: '+5491133334444',
  aiName: null,
  listingUrl: null,
};

describe('InterviewChat', () => {
  it('reads a local number with the country the agent picks, and shows the result', async () => {
    seedDraft('test-user', { ...filledProfile, name: 'Ana', city: 'Doral', step: 'lang' });
    const { props } = renderChat();
    const country = await screen.findByRole('combobox');
    fireEvent.change(country, { target: { value: 'US' } });
    fireEvent.click(screen.getByRole('button', { name: labels.next }));
    const phone = await screen.findByLabelText(labels.phoneLabel);
    fireEvent.change(phone, { target: { value: '305 555 0123' } });
    expect(screen.getByText(/\+13055550123 \(United States\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: labels.next }));
    await waitFor(() =>
      expect(props.action).toHaveBeenCalledWith(
        expect.objectContaining({ market: 'US', personalWhatsappE164: '+13055550123' }),
      ),
    );
  });

  it('normalizes a local market phone before saving the interview', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    renderChat({ action });

    fireEvent.change(screen.getByLabelText(labels.nameLabel), {
      target: { value: 'Ana Robles' },
    });
    fireEvent.click(screen.getByRole('button', { name: labels.next }));
    // Listing is now step 2; skip it to reach focus.
    await waitFor(() => {
      expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: labels.focusBoth })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: labels.focusBoth }));
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    fireEvent.change(screen.getByLabelText(labels.cityLabel), {
      target: { value: 'Buenos Aires' },
    });
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    // Phone is the final data step and triggers submit with the listing URL.
    fireEvent.change(screen.getByLabelText(labels.phoneLabel), {
      target: { value: '11 3333-4444' },
    });
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      displayName: 'Ana Robles',
      city: 'Buenos Aires',
      personalWhatsappE164: '+5491133334444',
    });
  });
});

describe('InterviewChat listing step validation', () => {
  it('accepts a scheme-less paste and sends it normalized', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    seedDraft('listing-ok', { step: 'listing' });
    renderChat({ userId: 'listing-ok', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(labels.listingLabel), {
      target: { value: 'www.zonaprop.com.ar/depto-123.html' },
    });
    expect(screen.queryByText(labels.errorInvalidListing)).toBeNull();
    const next = screen.getByRole('button', { name: labels.next }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);

    fireEvent.click(next);
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // focus
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // where
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // lang
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // phone -> submit

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      listingUrl: 'https://www.zonaprop.com.ar/depto-123.html',
    });
  });

  it('blocks Next with an inline error when the paste can never parse', async () => {
    seedDraft('listing-bad', { step: 'listing' });
    renderChat({ userId: 'listing-bad', initial: filledProfile });

    await waitFor(() => expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(labels.listingLabel), {
      target: { value: 'ftp://files.example.com/x' },
    });

    await waitFor(() => expect(screen.getByText(labels.errorInvalidListing)).toBeTruthy());
    expect((screen.getByRole('button', { name: labels.next }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Skip is the escape hatch and must stay live.
    expect(
      (screen.getByRole('button', { name: labels.listingSkip }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('announces the inline error and ties it to the input that caused it', async () => {
    // The inline error is the ONLY reason Next is disabled here, so a
    // screen-reader user who cannot perceive it just meets a dead button.
    seedDraft('listing-a11y', { step: 'listing' });
    renderChat({ userId: 'listing-a11y', initial: filledProfile });

    const field = await waitFor(() => screen.getByLabelText(labels.listingLabel));
    expect(field.getAttribute('aria-invalid')).toBe('false');
    expect(field.getAttribute('aria-describedby')).toBe('interview-listing-help');

    fireEvent.change(field, { target: { value: 'ftp://files.example.com/x' } });

    const message = await waitFor(() => screen.getByText(labels.errorInvalidListing));
    expect(message.getAttribute('role')).toBe('alert');
    expect(message.id).toBe('interview-listing-error');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toContain('interview-listing-error');
  });
});

describe('InterviewChat error codes', () => {
  const cases = [
    ['invalid_display_name', labels.errorInvalidName, labels.nameLabel],
    ['invalid_listing_url', labels.errorInvalidListing, labels.listingLabel],
    ['invalid_city', labels.errorInvalidCity, labels.cityLabel],
    ['invalid_phone', labels.errorInvalidPhone, labels.phoneLabel],
  ] as const;

  it.each(cases)(
    '%s renders its own message on the step that owns the field',
    async (errorCode, message, ownerLabel) => {
      const action = vi.fn().mockResolvedValue({ ok: false, errorCode });
      seedDraft(`code-${errorCode}`, { step: 'phone' });
      renderChat({ userId: `code-${errorCode}`, initial: filledProfile, action });

      await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: labels.next }));

      await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
      expect(screen.getByLabelText(ownerLabel)).toBeTruthy();
      expect(screen.queryByText(labels.error)).toBeNull();
    },
  );

  it.each([
    ['slug_taken', labels.errorSlugTaken],
    ['viewer_read_only', labels.errorViewerReadOnly],
    ['unauthorized', labels.errorUnauthorized],
  ] as const)('%s renders its own message without moving the agent', async (errorCode, message) => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode });
    seedDraft(`code-${errorCode}`, { step: 'phone' });
    renderChat({ userId: `code-${errorCode}`, initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
    expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy();
  });

  it('states invalid_listing_url once, not twice, on the step it routes to', async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode: 'invalid_listing_url' });
    // A draft is restored without revalidation, so the listing field can hold an
    // unparseable value while the agent stands on a later step. Submitting from
    // there routes them back to `listing`, where the inline field error and the
    // routed alert resolve to the same string.
    seedDraft('code-listing-dupe', { step: 'phone', listingUrl: 'ftp://files.example.com/x' });
    renderChat({ userId: 'code-listing-dupe', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy());
    expect(screen.getAllByText(labels.errorInvalidListing)).toHaveLength(1);
  });

  it('falls back to the generic string for a code the client does not know', async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode: 'a_code_added_later' });
    seedDraft('code-unknown', { step: 'phone' });
    renderChat({ userId: 'code-unknown', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByText(labels.error)).toBeTruthy());
    expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy();
  });
});

describe('InterviewChat error lifetime', () => {
  it('retires a field error the moment the agent edits the field it names', async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode: 'invalid_city' });
    seedDraft('error-edit', { step: 'phone' });
    renderChat({ userId: 'error-edit', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByLabelText(labels.cityLabel)).toBeTruthy());
    expect(screen.getByText(labels.errorInvalidCity)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(labels.cityLabel), { target: { value: 'Rosario' } });

    // Still standing on `where` with a corrected answer: telling them the city
    // is wrong is now a lie about a value they already fixed.
    await waitFor(() => expect(screen.queryByText(labels.errorInvalidCity)).toBeNull());
  });

  it('does not carry an error onto a step that does not own it', async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode: 'a_code_added_later' });
    seedDraft('error-nav', { step: 'phone' });
    renderChat({ userId: 'error-nav', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    // Generic owns no field, so it stays on `phone` where it was raised...
    await waitFor(() => expect(screen.getByText(labels.error)).toBeTruthy());

    // ...and must not follow the agent back through the answers they re-check.
    fireEvent.click(screen.getByRole('button', { name: labels.back })); // -> lang
    await waitFor(() => expect(screen.queryByText(labels.error)).toBeNull());
  });

  it('leaves nothing behind when the agent fixes the listing URL in place', async () => {
    const action = vi.fn().mockResolvedValue({ ok: false, errorCode: 'invalid_listing_url' });
    seedDraft('error-inline-swap', { step: 'phone', listingUrl: 'ftp://files.example.com/x' });
    renderChat({ userId: 'error-inline-swap', initial: filledProfile, action });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy());
    expect(screen.getAllByText(labels.errorInvalidListing)).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(labels.listingLabel), {
      target: { value: 'https://www.zonaprop.com.ar/ok.html' },
    });

    // The inline copy retires with the invalid value; the page-level copy must
    // not take its place, or the corrective action reads as having done nothing.
    await waitFor(() => expect(screen.queryAllByText(labels.errorInvalidListing)).toHaveLength(0));
    expect(
      (screen.getByRole('button', { name: labels.next }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe('InterviewChat closing CTA', () => {
  async function reachWow(userId: string, overrides: Partial<ChatProps>) {
    seedDraft(userId, { step: 'phone' });
    renderChat({ userId, initial: filledProfile, ...overrides });
    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));
    return waitFor(() => screen.getByText(labels.wowTitle));
  }

  it('sends an unpaid agent to billing', async () => {
    await reachWow('cta-unpaid', { paid: false });
    const cta = screen.getByRole('link', { name: labels.wowCta });
    expect(cta.getAttribute('href')).toBe('/es-AR/app/billing');
  });

  it('sends a paid agent to the new-listing form', async () => {
    await reachWow('cta-paid', { paid: true });
    const cta = screen.getByRole('link', { name: labels.wowCtaPaid });
    expect(cta.getAttribute('href')).toBe('/es-AR/app/listings/new');
  });

  it('sends a paid Team-intent agent back to welcome?intent=team', async () => {
    await reachWow('cta-team', {
      paid: true,
      teamIntent: true,
      welcomeTeamHref: '/es-AR/app/welcome?intent=team',
    });
    const cta = screen.getByRole('link', { name: labels.wowCtaTeam });
    expect(cta.getAttribute('href')).toBe('/es-AR/app/welcome?intent=team');
    expect(screen.queryByText(labels.wowCtaPaid)).toBeNull();
  });

  it('sends a read-only member to the team roster they can actually open', async () => {
    // A viewer inherits `paid` from the owner's plan, so the paid CTA fires for
    // them and points at a form that refuses every submit.
    await reachWow('cta-viewer', { paid: true, viewer: true });
    const cta = screen.getByRole('link', { name: labels.wowCtaViewer });
    expect(cta.getAttribute('href')).toBe('/es-AR/app/listings/company');
    expect(screen.queryByText(labels.wowCtaPaid)).toBeNull();
  });
});

describe('InterviewChat rerun prefill', () => {
  it('carries the stored onboarding listing URL through a rerun that never opens the step', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    seedDraft('rerun-keep', { step: 'phone' });
    renderChat({
      userId: 'rerun-keep',
      initial: { ...filledProfile, listingUrl: 'https://www.zonaprop.com.ar/prior.html' },
      action,
    });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      listingUrl: 'https://www.zonaprop.com.ar/prior.html',
    });
  });

  it('ignores a draft written before the listing prefill existed', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    // v1 drafts seeded listingUrl from '' rather than from the profile, so an
    // empty value in one records nothing about the agent's intent. Restoring it
    // under today's semantics (empty means "cleared") nulls onboardingListingUrl
    // on submit and the welcome auto-import card vanishes with no Skip click.
    window.localStorage.setItem(
      'reeltor.interview.v1.rerun-stale',
      JSON.stringify({ step: 'phone', listingUrl: '' }),
    );
    renderChat({
      userId: 'rerun-stale',
      initial: { ...filledProfile, listingUrl: 'https://www.zonaprop.com.ar/prior.html' },
      action,
    });

    // The stale draft is not read at all, so its step is dropped with it.
    expect((screen.getByLabelText(labels.nameLabel) as HTMLInputElement).value).toBe('Ana Robles');
    fireEvent.click(screen.getByRole('button', { name: labels.next }));
    await waitFor(() =>
      expect((screen.getByLabelText(labels.listingLabel) as HTMLInputElement).value).toBe(
        'https://www.zonaprop.com.ar/prior.html',
      ),
    );
  });

  it('keeps an explicit skip cleared when the agent resumes the same draft', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    // The counterpart to the case above, and why the fix is a version bump
    // rather than "treat empty as no opinion": inside the CURRENT draft format
    // an empty listingUrl is a decision the agent made against the prefill.
    seedDraft('rerun-skipped', { step: 'phone', listingUrl: '' });
    renderChat({
      userId: 'rerun-skipped',
      initial: { ...filledProfile, listingUrl: 'https://www.zonaprop.com.ar/prior.html' },
      action,
    });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({ listingUrl: undefined });
  });

  it('still clears the stored URL when the agent explicitly skips', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    seedDraft('rerun-skip', { step: 'listing' });
    renderChat({
      userId: 'rerun-skip',
      initial: { ...filledProfile, listingUrl: 'https://www.zonaprop.com.ar/prior.html' },
      action,
    });

    await waitFor(() =>
      expect((screen.getByLabelText(labels.listingLabel) as HTMLInputElement).value).toBe(
        'https://www.zonaprop.com.ar/prior.html',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // focus
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // where
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // lang
    fireEvent.click(screen.getByRole('button', { name: labels.next })); // phone -> submit

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({ listingUrl: undefined });
  });
});

describe('InterviewChat $0 skip, form submit, and import CTA', () => {
  it('allows skipping the phone step when whatsappEnabled is false', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true });
    seedDraft('wa-disabled-skip', { step: 'phone' });
    renderChat({
      userId: 'wa-disabled-skip',
      whatsappEnabled: false,
      initial: { ...filledProfile, personalWhatsappE164: null },
      action,
    });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.phoneSkip }));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action.mock.calls[0]?.[0]).toMatchObject({
      personalWhatsappE164: '',
    });
    await waitFor(() => expect(screen.getByText(labels.wowTitle)).toBeTruthy());
  });

  it('advances a question step on form submit (Enter key)', async () => {
    renderChat({ userId: 'enter-advance' });
    const nameInput = screen.getByLabelText(labels.nameLabel);
    fireEvent.change(nameInput, { target: { value: 'Ana Robles' } });
    fireEvent.submit(nameInput.closest('form')!);
    await waitFor(() => expect(screen.getByLabelText(labels.listingLabel)).toBeTruthy());
  });

  it('routes wow CTA straight to the imported listing when importId is returned', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true, importId: 'imp-777' });
    seedDraft('cta-imported', { step: 'phone' });
    renderChat({
      userId: 'cta-imported',
      paid: true,
      initial: filledProfile,
      action,
    });

    await waitFor(() => expect(screen.getByLabelText(labels.phoneLabel)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: labels.next }));

    await waitFor(() => expect(screen.getByText(labels.wowTitle)).toBeTruthy());
    const cta = screen.getByRole('link', { name: labels.wowCtaImported });
    expect(cta.getAttribute('href')).toBe('/es-AR/app/listings/new?importId=imp-777');
  });
});
