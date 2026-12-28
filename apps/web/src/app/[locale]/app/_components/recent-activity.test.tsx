// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RecentConversations, RecentListings } from './recent-activity';
import type { Listing } from '@reeltor/db';

afterEach(() => cleanup());

const CONV_LABELS = {
  title: 'Recent conversations',
  viewAll: 'View inbox',
  emptyTitle: 'No conversations yet',
  emptyBody: 'Buyers show up here as soon as they message you.',
  emptyCtaWhatsapp: 'Connect WhatsApp',
  emptyCtaListing: 'Add a listing',
  emptyCtaShare: 'Open your public page',
  webBuyer: 'Web visitor',
  waBuyer: 'WhatsApp buyer',
  awaiting: 'Awaiting you',
  aiHandling: 'AI handling',
  idle: 'No reply pending',
};

describe('RecentConversations empty state', () => {
  it('offers WhatsApp and listing CTAs when work WhatsApp is not paired', () => {
    render(
      <RecentConversations
        locale="en"
        conversations={[]}
        whatsappPaired={false}
        publicProfileUrl="https://example.com/u/ana"
        labels={CONV_LABELS}
      />,
    );
    expect(screen.getByRole('link', { name: CONV_LABELS.emptyCtaWhatsapp }).getAttribute('href')).toBe(
      '/en/app/whatsapp',
    );
    expect(screen.getByRole('link', { name: CONV_LABELS.emptyCtaListing }).getAttribute('href')).toBe(
      '/en/app/listings/new',
    );
    expect(screen.queryByRole('link', { name: CONV_LABELS.emptyCtaShare })).toBeNull();
  });

  it('offers the public page and listing CTAs when WhatsApp is paired', () => {
    render(
      <RecentConversations
        locale="en"
        conversations={[]}
        whatsappPaired
        publicProfileUrl="https://example.com/u/ana"
        labels={CONV_LABELS}
      />,
    );
    expect(screen.getByRole('link', { name: CONV_LABELS.emptyCtaShare }).getAttribute('href')).toBe(
      'https://example.com/u/ana',
    );
    expect(screen.queryByRole('link', { name: CONV_LABELS.emptyCtaWhatsapp })).toBeNull();
  });

  it('hides empty CTAs when there are conversations', () => {
    render(
      <RecentConversations
        locale="en"
        conversations={[
          {
            id: 'c1',
            buyerJid: '54911@s.whatsapp.net',
            buyerName: 'Camila',
            listingTitle: 'Recoleta',
            lastMessagePreview: 'Hola',
            lastMessageAt: new Date(),
            awaitingReply: false,
            automatic: true,
            isDemo: false,
          },
        ]}
        whatsappPaired={false}
        publicProfileUrl={null}
        labels={CONV_LABELS}
      />,
    );
    expect(screen.queryByRole('link', { name: CONV_LABELS.emptyCtaWhatsapp })).toBeNull();
    expect(screen.getByText('Camila')).toBeTruthy();
  });
});

describe('RecentListings', () => {
  it('renders the shared StatusBadge for an active listing', () => {
    const listing = {
      id: 'l1',
      status: 'active',
      addressFull: 'Av. Callao 1234',
      addressPublicPart: 'Recoleta 3 amb',
      neighborhood: 'Recoleta',
      priceCents: 25000000,
      currency: 'USD',
    } as Listing;
    render(
      <RecentListings
        locale="en"
        listings={[listing]}
        coverUrls={{}}
        statusLabel={() => 'Active'}
        labels={{
          title: 'Recent listings',
          viewAll: 'View all',
          empty: 'None',
          newListing: 'New listing',
        }}
      />,
    );
    const badge = screen.getByText(/Active/);
    expect(badge.textContent).toContain('Active');
    expect(badge.querySelector('svg')).toBeTruthy();
  });
});
