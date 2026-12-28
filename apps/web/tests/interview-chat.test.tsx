// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import { InterviewChat } from '@/components/onboarding/interview-chat';

afterEach(() => {
  cleanup();
  // InterviewChat persists drafts under interview-draft:<userId>; clear so
  // each case starts on the name step instead of a restored mid-flow step.
  window.localStorage?.clear();
});

const labels = {
  ...enMessages.interview,
  phoneQ: 'What WhatsApp number should we use if a buyer needs you?',
  phonePlaceholder: '+12125550178',
} as Record<string, string>;

function setup(action = vi.fn(async () => ({ ok: true }))) {
  render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <InterviewChat
        locale="en"
        userId="test-user"
        initial={null}
        labels={labels as never}
        marketLabels={{
          AR: 'Argentina (AR)',
          BR: 'Brazil (BR)',
          UAE: 'UAE',
          US: 'United States (US)',
          MX: 'Mexico (MX)',
          ES: 'Spain (ES)',
          UK: 'United Kingdom (UK)',
        }}
        sampleVideoUrl="https://r2.example/sample.mp4"
        paid={false}
        viewer={false}
        billingHref="/en/app/billing"
        listingsNewHref="/en/app/listings/new"
        companyListingsHref="/en/app/listings/company"
        action={action}
      />
    </NextIntlClientProvider>,
  );
  return action;
}

describe('InterviewChat (Task 8)', () => {
  it('exposes the interview title and readable input names to assistive tech', async () => {
    setup();

    expect(screen.getByRole('heading', { level: 1, name: labels.metadataTitle })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: labels.nameLabel })).toBeTruthy();

    fireEvent.change(screen.getByRole('textbox', { name: labels.nameLabel }), { target: { value: 'Camila' } });
    fireEvent.click(screen.getByText(labels.next));

    // Portal link is step 2 (activation): skip to reach profile questions.
    await screen.findByText(labels.listingQ);
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));
    expect(await screen.findByPlaceholderText(labels.specialtyPlaceholder)).toBeTruthy();
  });

  it('walks through the questions and submits, then shows the wow CTA', async () => {
    const action = setup();
    // name
    fireEvent.change(screen.getByRole('textbox', { name: labels.nameLabel }), { target: { value: 'Camila' } });
    fireEvent.click(screen.getByText(labels.next));
    // listing (portal) -> skip early so the wow path still completes
    await screen.findByText(labels.listingQ);
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));
    // focus
    fireEvent.click(await screen.findByText(labels.focusListing));
    fireEvent.click(screen.getByText(labels.next));
    // where
    fireEvent.change(await screen.findByRole('textbox', { name: labels.cityLabel }), { target: { value: 'Palermo' } });
    fireEvent.click(screen.getByText(labels.next));
    // languages (prechecked en) -> next
    await screen.findByText(labels.langQ);
    fireEvent.click(screen.getByText(labels.next));
    // personal WhatsApp
    fireEvent.change(await screen.findByRole('textbox', { name: labels.phoneLabel }), { target: { value: '+12125550178' } });
    fireEvent.click(screen.getByText(labels.next));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({
      displayName: 'Camila',
      focus: 'listing_side',
      city: 'Palermo',
      personalWhatsappE164: '+12125550178',
    }));
    await screen.findByText(labels.wowCta);
  });

  it('does not submit the interview until a valid personal WhatsApp number is entered', async () => {
    const action = setup();
    fireEvent.change(screen.getByRole('textbox', { name: labels.nameLabel }), { target: { value: 'Nora' } });
    fireEvent.click(screen.getByText(labels.next));
    await screen.findByText(labels.listingQ);
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));
    fireEvent.click(await screen.findByText(labels.focusBoth));
    fireEvent.click(screen.getByText(labels.next));
    fireEvent.change(await screen.findByRole('textbox', { name: labels.cityLabel }), { target: { value: 'Miami' } });
    fireEvent.click(screen.getByText(labels.next));
    await screen.findByText(labels.langQ);
    fireEvent.click(screen.getByText(labels.next));

    expect(screen.queryByRole('button', { name: 'Set up WhatsApp later' })).toBeNull();
    fireEvent.click(screen.getByText(labels.next));
    expect(action).not.toHaveBeenCalled();

    fireEvent.change(await screen.findByRole('textbox', { name: labels.phoneLabel }), {
      target: { value: '+12125550178' },
    });
    fireEvent.click(screen.getByText(labels.next));

    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(action).toHaveBeenCalledWith(expect.objectContaining({
      displayName: 'Nora',
      focus: 'both',
      city: 'Miami',
      personalWhatsappE164: '+12125550178',
    }));
  });

  it('proposes a country after the city step', async () => {
    setup();

    fireEvent.change(screen.getByRole('textbox', { name: labels.nameLabel }), { target: { value: 'Lucia' } });
    fireEvent.click(screen.getByText(labels.next));
    await screen.findByText(labels.listingQ);
    fireEvent.click(screen.getByRole('button', { name: labels.listingSkip }));
    fireEvent.click(await screen.findByText(labels.focusListing));
    fireEvent.click(screen.getByText(labels.next));
    fireEvent.change(await screen.findByRole('textbox', { name: labels.cityLabel }), { target: { value: 'Buenos Aires' } });
    fireEvent.click(screen.getByText(labels.next));

    const country = await screen.findByRole('combobox', { name: /Country/ });
    expect((country as HTMLSelectElement).value).toBe('AR');
  });
});
