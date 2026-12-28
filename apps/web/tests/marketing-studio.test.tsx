// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  dismissMarketingOpportunityAction: vi.fn(),
  quickPostAction: vi.fn(),
  recordMarketingPostEventAction: vi.fn(),
  updateMarketingPostCaptionAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock('next-intl', () => ({
  useTranslations: () => {
    const labels: Record<string, string> = {
      newPost: 'New post',
      modeListing: 'Listing post',
      modeBrand: 'Brand post',
      creditsAvailable: '30 post credits available.',
      pickListing: 'Choose a listing',
      listingSearch: 'Search listings',
      listingSearchPlaceholder: 'Search by address',
      listingCount: 'listingCount',
      noListingMatch: 'No matching listings',
      selectedListing: 'Selected listing',
      listingHasAiPhoto: 'AI photo ready',
      listingNoPhotos: 'No photos',
      heroPhoto: 'Cover photo',
      'imageTreatment.label': 'AI image finish',
      'imageTreatment.description': 'Use one touch-up credit to polish the photo.',
      'imageTreatment.existing': 'This listing already has an AI-ready photo.',
      'imageTreatment.noCredits': 'Add touch-up credits.',
      'imageTreatment.noPhotos': 'Add listing photos first.',
      createPost: 'Create post — ready to share',
      generating: 'Generating...',
      'generationStatus.title': 'Creating post package',
      'generationStatus.images': 'Selecting the best image',
      'generationStatus.treatment': 'Polishing the hero photo with AI',
      'generationStatus.copy': 'Writing caption and copy',
      'generationStatus.render': 'Rendering share images',
      billingLink: 'Manage billing',
      readyTitle: 'Ready to post',
      shareStory: 'Share story image',
      shareCaption: 'Share caption',
      downloadAll: 'Download images',
      socialCaption: 'Social caption',
      portalDescription: 'Portal description',
      emailTeaser: 'Email teaser',
      variants: 'Creative variants',
      whyThisWorks: 'Why this works',
      saveCaption: 'Save caption',
      recentHeading: 'Recent',
      recentPostAria: 'Open post: {label}, {date}',
      opportunitiesHeading: 'Ready moves',
      prepareOpportunity: 'Prepare',
      dismissOpportunity: 'Dismiss',
      manualHeading: 'Manual post',
      'recommendations.title': 'Post this today',
      'recommendations.subtitle': 'Realtor picked the strongest marketing move from your listings.',
      'recommendations.secondaryTitle': 'Other useful moves',
      'recommendations.manualToggle': 'Create manually',
      'opportunityReasons.ready_video_without_post': 'Your video is ready.',
      'opportunityReasons.ai_photo_without_post': 'Your AI photos are ready.',
      'opportunityReasons.new_listing_without_post': 'This listing is fresh.',
      'opportunityReasons.stale_listing_without_recent_post': 'This listing has gone quiet.',
      'opportunityReasons.price_drop_detected': 'The price changed.',
      'opportunityReasons.brand_presence_gap': 'Keep your brand visible.',
      'commands.just_listed': 'Just listed',
      'commands.open_house': 'Open house',
      'commands.price_improved': 'Price drop',
      'commands.just_sold': 'Just sold',
      'templates.brand_card.label': 'Brand card',
      'fields.openHouseWhen': 'Open house date & time',
      'fields.oldPrice': 'Previous price (optional)',
      'gallery.copy': 'Copy',
      'errors.no_photo': 'Add a photo to this listing first.',
      'errors.insufficient_credits': "You're out of post credits this month.",
      'errors.insufficient_touchup_credits': "You're out of touch-up credits.",
      'errors.network':
        'Connection dropped. Your request was saved, retry safely.',
      retry: 'Retry',
      'samplePreview.badge': 'Example — no credits used',
      'samplePreview.title': 'See what a polished post can look like',
      'samplePreview.body': 'This preview is display-only. Shareable posts require a real property with photos.',
      'samplePreview.cta': 'Add a real property',
      'samplePreview.brandCta': 'Create a brand post',
      'emptyNoListings.brandCta': 'Create a brand post',
      studioRegion: 'Marketing post studio',
      'notices.postNotFound':
        'That post could not be found. It may have been archived or deleted.',
      'notices.generated': 'Post package ready.',
    };
    return (key: string, values?: Record<string, unknown>) => {
      let out = labels[key] ?? key;
      if (values) {
        for (const [k, v] of Object.entries(values)) {
          out = out.replaceAll(`{${k}}`, String(v));
        }
      }
      return out;
    };
  },
}));

vi.mock('../src/app/[locale]/app/marketing/_actions', () => ({
  dismissMarketingOpportunityAction: mocks.dismissMarketingOpportunityAction,
  quickPostAction: mocks.quickPostAction,
  recordMarketingPostEventAction: mocks.recordMarketingPostEventAction,
  updateMarketingPostCaptionAction: mocks.updateMarketingPostCaptionAction,
}));

import { PostReady } from '../src/app/[locale]/app/marketing/_components/post-ready';
import { ReadyPackage } from '../src/app/[locale]/app/marketing/_components/ready-package';

const listings = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    label: '123 Main St',
    photos: [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', url: '/front.png', isTouchedUp: true },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', url: '/kitchen.png', isTouchedUp: false },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    label: '88 Ocean Ave',
    photos: [
      { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', url: '/ocean.png', isTouchedUp: false },
    ],
  },
];

const readyPost = {
  id: '11111111-1111-4111-8111-111111111111',
  template: 'just_listed',
  status: 'ready',
  caption: 'Hello',
  hashtags: ['#home'],
  createdAt: '2026-06-30T10:00:00.000Z',
  scheduledAt: null,
  publishedAt: null,
  listingSnapshot: { label: 'Palermo' },
  assets: [
    {
      aspect: '1x1',
      url: '/api/marketing/asset?key=x',
      key: 'x',
    },
  ],
};

function largeListingSet(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(3, '0');
    return {
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      label: `Listing ${n} Palermo Tower`,
      photos: [
        {
          id: `photo-${n}`,
          url: `/listing-${n}.png`,
          isTouchedUp: index % 3 === 0,
        },
      ],
    };
  });
}

beforeEach(() => {
  mocks.refresh.mockReset();
  mocks.dismissMarketingOpportunityAction.mockReset();
  mocks.dismissMarketingOpportunityAction.mockResolvedValue({ ok: true });
  mocks.quickPostAction.mockReset();
  mocks.quickPostAction.mockResolvedValue({
    ok: true,
    postId: '99999999-9999-4999-8999-999999999999',
    caption: 'Open house this weekend',
    hashtags: ['#openhouse', '#realtor'],
    copyPack: {
      description: 'Spacious home near the coast.',
      socialBlurb: 'Open house this weekend — message me.',
      emailTeaser: 'New listing you should see.',
    },
    assets: [
      {
        aspect: '9x16',
        key: 'users/u/marketing/p/open_house.9x16.png',
        width: 1080,
        height: 1920,
      },
      {
        aspect: '1x1',
        key: 'users/u/marketing/p/open_house.1x1.png',
        width: 1080,
        height: 1080,
      },
    ],
    remainingPostCredits: 29,
  });
  mocks.recordMarketingPostEventAction.mockReset();
  mocks.recordMarketingPostEventAction.mockResolvedValue({ ok: true });
  mocks.updateMarketingPostCaptionAction.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PostReady', () => {
  it('shows an honest sample preview without exposing it to generation controls', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[]}
        posts={[]}
        samplePreview={{
          id: '33333333-3333-4333-8333-333333333333',
          slug: 'sample-palermo',
          isSample: true,
          title: 'Sample property · Palermo',
          address: 'Palermo, Buenos Aires',
          priceCents: '35000000',
          currency: 'USD',
          coverUrl: '/samples/palermo-living-room.jpg',
          videoUrl: '/samples/reeltor-sample.mp4',
          photos: [],
          detailHref: '/en/app/listings/33333333-3333-4333-8333-333333333333',
          videoHref: '/en/app/listings/33333333-3333-4333-8333-333333333333?tab=video',
        }}
      />,
    );

    expect(screen.getByText('Example — no credits used')).toBeTruthy();
    expect(screen.getByText('See what a polished post can look like')).toBeTruthy();
    expect(screen.getByText(/shareable posts require a real property with photos/i)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Add a real property' }).getAttribute('href'),
    ).toBe('/en/app/listings/new');
    expect(screen.queryByLabelText(/search listings/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /create post/i })).toBeNull();
    expect(mocks.quickPostAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Create a brand post' }));
    expect(screen.getByRole('button', { name: /create post/i })).toBeTruthy();
    expect(screen.queryByLabelText(/search listings/i)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: 'Marketing post studio' }),
    );
  });

  it('keeps brand-post creation available in the true empty state and focuses the studio', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[]}
        posts={[]}
        samplePreview={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create a brand post' }));

    expect(screen.getByText('Brand post')).toBeTruthy();
    expect(screen.queryByLabelText(/search listings/i)).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: 'Marketing post studio' }),
    );
  });

  it('generates a package with the selected listing, command, and template inputs', async () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/search listings/i), {
      target: { value: 'Ocean' },
    });
    fireEvent.click(screen.getByRole('option', { name: /88 Ocean Ave/i }));
    fireEvent.click(screen.getByRole('button', { name: /open house/i }));
    fireEvent.change(screen.getByLabelText(/open house date/i), {
      target: { value: '2026-07-05T14:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith({
      requestId: expect.any(String),
      listingId: listings[1]!.id,
      template: 'open_house',
      templateInputs: { openHouseWhen: '2026-07-05T14:00' },
    });
    expect(mocks.refresh).toHaveBeenCalled();
    expect(await screen.findByDisplayValue('Open house this weekend')).toBeTruthy();
  });

  // Q2: transport throw must not unmount / mint a new requestId on Retry.
  it('keeps the same requestId when generate throws and the user retries', async () => {
    mocks.quickPostAction
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({
        ok: true,
        postId: '99999999-9999-4999-8999-999999999999',
        caption: 'Open house this weekend',
        hashtags: ['#openhouse'],
        copyPack: {
          description: 'Spacious home near the coast.',
          socialBlurb: 'Open house this weekend.',
          emailTeaser: 'New listing you should see.',
        },
        assets: [
          {
            aspect: '1x1',
            key: 'users/u/marketing/p/oh.1x1.png',
            width: 1080,
            height: 1080,
          },
        ],
        remainingPostCredits: 29,
      });

    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/search listings/i), {
      target: { value: 'Ocean' },
    });
    fireEvent.click(screen.getByRole('option', { name: /88 Ocean Ave/i }));
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    expect(
      await screen.findByText(
        'Connection dropped. Your request was saved, retry safely.',
      ),
    ).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));

    const firstId = mocks.quickPostAction.mock.calls[0]![0].requestId as string;
    fireEvent.click(retry);

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalledTimes(2));
    expect(mocks.quickPostAction.mock.calls[1]![0].requestId).toBe(firstId);
  });

  it('filters sample listings out of manual selection and generation', async () => {
    const sampleListing = {
      id: '33333333-3333-4333-8333-333333333333',
      label: 'Broken sample listing',
      isSample: true,
      photos: [{ id: 'sample-photo', url: '/missing-sample.png', isTouchedUp: false }],
    };

    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[sampleListing, listings[1]!]}
        posts={[]}
      />,
    );

    expect(screen.queryByText('Broken sample listing')).toBeNull();
    expect(screen.getByText('88 Ocean Ave')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith({
      requestId: expect.any(String),
      listingId: listings[1]!.id,
      template: 'just_listed',
      templateInputs: {},
    });
  });

  it('filters sample opportunities out of the recommendations rail', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[
          {
            id: '33333333-3333-4333-8333-333333333333',
            label: 'Sample showcase',
            isSample: true,
            photos: [{ id: 'sample-photo', url: '/sample.png', isTouchedUp: false }],
          },
          listings[0]!,
        ]}
        posts={[]}
        opportunities={[
          {
            id: 'sample:listing',
            listingId: '33333333-3333-4333-8333-333333333333',
            listingLabel: 'Sample showcase',
            type: 'promote_touched_up_photos',
            priority: 100,
            score: 100,
            reasonKey: 'ai_photo_without_post',
            reasons: ['ai_photo_without_post'],
            recommendedTemplate: 'just_listed',
            recommendedInputs: {},
          },
        ]}
      />,
    );

    expect(screen.queryByText('Sample showcase')).toBeNull();
    expect(screen.queryByText('Ready moves')).toBeNull();
    expect(screen.getByText('New post')).toBeTruthy();
  });

  it('searches large listing inventories instead of forcing a long select menu', async () => {
    const manyListings = largeListingSet(100);
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={manyListings}
        posts={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/search listings/i), {
      target: { value: '087' },
    });
    fireEvent.click(screen.getByRole('option', { name: /Listing 087 Palermo Tower/i }));
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith({
      requestId: expect.any(String),
      listingId: manyListings[86]!.id,
      template: 'just_listed',
      templateInputs: {},
    });
  });

  it('can request AI image finish when touch-up credits are available', async () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        touchupCredits={2}
        listings={listings}
        posts={[]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/search listings/i), {
      target: { value: 'Ocean' },
    });
    fireEvent.click(screen.getByRole('option', { name: /88 Ocean Ave/i }));
    fireEvent.click(screen.getByLabelText(/AI image finish/i));
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith({
      requestId: expect.any(String),
      listingId: listings[1]!.id,
      template: 'just_listed',
      templateInputs: {},
      imageTreatment: {
        mode: 'apply',
        preset: 'marketing_warm',
      },
    });
  });

  it('shows concrete generation progress while the post package is being created', async () => {
    let resolveAction: (value: Awaited<ReturnType<typeof mocks.quickPostAction>>) => void;
    mocks.quickPostAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAction = resolve;
      }),
    );

    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    expect((await screen.findByRole('status')).textContent).toContain(
      'Creating post package',
    );
    expect(screen.getByText('Selecting the best image')).toBeTruthy();
    expect(screen.getByText('Writing caption and copy')).toBeTruthy();
    expect(screen.getByText('Rendering share images')).toBeTruthy();

    resolveAction!({
      ok: true,
      postId: '99999999-9999-4999-8999-999999999999',
      caption: 'Done',
      hashtags: ['#home'],
      copyPack: undefined,
      assets: [],
      remainingPostCredits: 29,
    });
    await waitFor(() => expect(screen.getByDisplayValue('Done')).toBeTruthy());
  });

  it('prefills a recommended opportunity before the explicit create click', async () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
        opportunities={[
          {
            id: 'promote_video:listing',
            listingId: listings[1]!.id,
            listingLabel: '88 Ocean Ave',
            type: 'promote_video',
            priority: 105,
            score: 105,
            reasonKey: 'ready_video_without_post',
            reasons: ['ready_video_without_post'],
            recommendedTemplate: 'just_listed',
            recommendedInputs: {},
          },
        ]}
      />,
    );

    expect(screen.getByText('Ready moves')).toBeTruthy();
    expect(screen.getAllByText('88 Ocean Ave').length).toBeGreaterThan(0);
    expect(screen.getByText('Your video is ready.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /prepare/i }));

    expect(mocks.quickPostAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith({
      requestId: expect.any(String),
      listingId: listings[1]!.id,
      template: 'just_listed',
      templateInputs: {},
    });
  });

  it('shows a primary recommendation dashboard with manual creation still accessible', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
        opportunities={[
          {
            id: 'video:listing',
            listingId: listings[1]!.id,
            listingLabel: '88 Ocean Ave',
            type: 'promote_video',
            priority: 105,
            score: 105,
            reasonKey: 'ready_video_without_post',
            reasons: ['ready_video_without_post'],
            recommendedTemplate: 'just_listed',
            recommendedInputs: {},
          },
          {
            id: 'photo:listing',
            listingId: listings[0]!.id,
            listingLabel: '123 Main St',
            type: 'promote_touched_up_photos',
            priority: 100,
            score: 100,
            reasonKey: 'ai_photo_without_post',
            reasons: ['ai_photo_without_post'],
            recommendedTemplate: 'just_listed',
            recommendedInputs: {},
          },
        ]}
      />,
    );

    expect(screen.getByText('Post this today')).toBeTruthy();
    expect(
      screen.getByText('Realtor picked the strongest marketing move from your listings.'),
    ).toBeTruthy();
    expect(screen.getByText('Other useful moves')).toBeTruthy();
    expect(screen.getByText('Manual post')).toBeTruthy();
    expect(screen.getByRole('button', { name: /create post/i })).toBeTruthy();
  });

  it('prepares a brand opportunity without auto-generating a post', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[]}
        posts={[]}
        opportunities={[
          {
            id: 'brand-authority',
            listingId: null,
            listingLabel: null,
            type: 'brand_authority',
            priority: 10,
            score: 10,
            reasonKey: 'brand_presence_gap',
            reasons: ['brand_presence_gap'],
            recommendedTemplate: 'brand_card',
            recommendedInputs: {
              brandHeadline: 'Your next move deserves sharper marketing',
              brandCta: 'Message me for a sharper pricing plan',
            },
          },
        ]}
      />,
    );

    expect(screen.getByText('Brand post')).toBeTruthy();
    expect(screen.getByText('Keep your brand visible.')).toBeTruthy();

    const prepare = screen.getByRole('button', { name: /prepare/i });
    expect((prepare as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(prepare);
    expect(mocks.quickPostAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /brand card/i })).toBeTruthy();
  });

  it('dismisses a recommended opportunity and hides it immediately', async () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
        opportunities={[
          {
            id: 'promote_video:listing',
            listingId: listings[1]!.id,
            listingLabel: '88 Ocean Ave',
            type: 'promote_video',
            priority: 105,
            score: 105,
            reasonKey: 'ready_video_without_post',
            reasons: ['ready_video_without_post'],
            recommendedTemplate: 'just_listed',
            recommendedInputs: {},
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));

    expect(screen.queryByText('Your video is ready.')).toBeNull();
    await waitFor(() =>
      expect(mocks.dismissMarketingOpportunityAction).toHaveBeenCalledWith({
        listingId: listings[1]!.id,
        opportunityType: 'promote_video',
      }),
    );
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it('does not auto-generate from a deep link without an explicit click', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
        initialListingId={listings[0]!.id}
      />,
    );

    expect(mocks.quickPostAction).not.toHaveBeenCalled();
  });

  it('does not swap a linked listing it cannot use for another one', () => {
    render(
      <PostReady locale="en" postCredits={30} listings={listings} initialListingId="not-mine" />,
    );
    expect(screen.getByText('notices.listingNotAvailable')).toBeTruthy();
    const create = screen.getByRole('button', { name: /Create post/ });
    expect((create as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks for a public photo when all of them are hidden', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[{ ...listings[0]!, photos: [], allPhotosHidden: true }]}
      />,
    );
    expect(screen.getByText('errors.no_public_photo')).toBeTruthy();
  });

  it('does not leak template-specific fields after switching commands', async () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /open house/i }));
    fireEvent.change(screen.getByLabelText(/open house date/i), {
      target: { value: '2026-07-05T14:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: /just listed/i }));
    fireEvent.click(screen.getByRole('button', { name: /create post/i }));

    await waitFor(() => expect(mocks.quickPostAction).toHaveBeenCalled());
    expect(mocks.quickPostAction).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'just_listed',
        templateInputs: {},
      }),
    );
  });

  it('exposes selected command state to assistive tech', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[]}
      />,
    );

    expect(
      screen.getByRole('button', { name: /just listed/i }).getAttribute('aria-pressed'),
    ).toBe('true');
    const openHouse = screen.getByRole('button', { name: /open house/i });
    fireEvent.click(openHouse);
    expect(openHouse.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers an integrations/settings link when post quota is exhausted', () => {
    render(
      <PostReady
        locale="en"
        postCredits={0}
        listings={listings}
        posts={[]}
      />,
    );
    expect(
      screen.getByRole('link', { name: /manage billing/i }).getAttribute('href'),
    ).toBe('/en/app/settings?tab=integrations');
  });

  it('reloads a saved post when a recent row is clicked', () => {
    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={[
          {
            id: '55555555-5555-4555-8555-555555555555',
            label: 'Fallback',
            photos: [{ id: 'p1', url: '/x.png', isTouchedUp: false }],
          },
        ]}
        posts={[readyPost]}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: /Open post: Palermo, Jun 30, 2026/i,
      }),
    );
    expect(screen.getByDisplayValue('Hello')).toBeTruthy();
  });

  it('formats recent post dates in the agent timezone, not the runtime zone', () => {
    const tokyoPost = {
      ...readyPost,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      createdAt: '2026-09-07T20:00:00.000Z',
    };
    render(
      <PostReady
        locale="en"
        timeZone="Asia/Tokyo"
        postCredits={30}
        listings={[
          {
            id: '55555555-5555-4555-8555-555555555555',
            label: 'Fallback',
            photos: [{ id: 'p1', url: '/x.png', isTouchedUp: false }],
          },
        ]}
        posts={[tokyoPost]}
      />,
    );

    expect(screen.getByText('Sep 8, 2026')).toBeTruthy();
    expect(screen.queryByText('Sep 7, 2026')).toBeNull();
    expect(
      screen.getByRole('button', { name: /Open post: Palermo, Sep 8, 2026/i }),
    ).toBeTruthy();
  });

  it('shows a post-not-found notice for unmatched ?post= without substituting newest', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    render(
      <PostReady
        locale="en"
        postCredits={30}
        listings={listings}
        posts={[readyPost]}
        initialPostId="00000000-0000-4000-8000-000000000099"
      />,
    );

    expect(
      screen.getByText(
        /That post could not be found\. It may have been archived or deleted\./i,
      ),
    ).toBeTruthy();
    // Must not load the newest package as if it matched the deep link.
    expect(screen.queryByDisplayValue('Hello')).toBeNull();
    expect(screen.queryByText('Ready to post')).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('ReadyPackage', () => {
  const labels = {
    readyTitle: 'Ready to post',
    shareStory: 'Share story image',
    shareCaption: 'Share caption',
    downloadAll: 'Download images',
    downloadAsset: 'Download __ASPECT__ image',
    socialCaption: 'Social caption',
    portalDescription: 'Portal description',
    emailTeaser: 'Email teaser',
    copy: 'Copy',
    saveCaption: 'Save caption',
    variants: 'Creative variants',
    whyThisWorks: 'Why this works',
    saved: 'Saved',
    copied: 'Copied',
  };

  it('names preview download links and associates the caption textarea label', () => {
    render(
      <ReadyPackage
        assets={[
          {
            aspect: '9x16',
            key: 'users/u/marketing/p/story.png',
            url: '/api/marketing/asset?key=story',
          },
          {
            aspect: '1x1',
            key: 'users/u/marketing/p/feed.png',
            url: '/api/marketing/asset?key=feed',
          },
        ]}
        caption="Caption text"
        hashtags={[]}
        onCaptionChange={vi.fn()}
        labels={labels}
      />,
    );

    expect(screen.getByRole('link', { name: 'Download 9x16 image' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download 1x1 image' })).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: 'Social caption' }) as HTMLTextAreaElement)
        .value,
    ).toBe('Caption text');
  });

  it('shares the story image with the caption when native file sharing is supported', async () => {
    const share = vi.fn();
    const canShare = vi.fn(() => true);
    const onEvent = vi.fn();
    const fetch = vi.fn(async () => ({
      blob: async () => new Blob(['png'], { type: 'image/png' }),
    }));
    Object.assign(navigator, { share, canShare });
    vi.stubGlobal('fetch', fetch);

    render(
      <ReadyPackage
        assets={[
          {
            aspect: '9x16',
            key: 'users/u/marketing/p/a.png',
            url: '/api/marketing/asset?key=a',
          },
        ]}
        caption="Hello"
        hashtags={['#home']}
        onCaptionChange={vi.fn()}
        onSaveCaption={vi.fn()}
        onEvent={onEvent}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /share story image/i }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(onEvent).toHaveBeenCalledWith('share_started', {
      aspect: '9x16',
      withImage: true,
      variantId: 'legacy',
    });
    expect(fetch).toHaveBeenCalledWith('/api/marketing/asset?key=a');
    expect(share.mock.calls[0]![0]).toMatchObject({ text: 'Hello\n\n#home' });
    expect(share.mock.calls[0]![0].files).toHaveLength(1);
  });

  it('emits events for caption copy, copy-pack copy, and image downloads', () => {
    const onEvent = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn() },
    });

    render(
      <ReadyPackage
        assets={[
          {
            aspect: '1x1',
            key: 'users/u/marketing/p/feed.png',
            url: '/api/marketing/asset?key=feed',
          },
          {
            aspect: '9x16',
            key: 'users/u/marketing/p/story.png',
            url: '/api/marketing/asset?key=story',
          },
        ]}
        caption="Hello"
        hashtags={['#home']}
        copyPack={{
          description: 'Portal copy',
          socialBlurb: 'Social copy',
          emailTeaser: 'Email copy',
        }}
        onEvent={onEvent}
        labels={labels}
      />,
    );

    const copyButtons = screen.getAllByRole('button', { name: /^copy$/i });
    fireEvent.click(copyButtons[0]!);
    fireEvent.click(copyButtons[1]!);
    fireEvent.click(screen.getByRole('button', { name: /download images/i }));

    expect(onEvent).toHaveBeenCalledWith('caption_copied', {
      surface: 'caption',
      variantId: 'legacy',
    });
    expect(onEvent).toHaveBeenCalledWith('copy_copied', {
      field: 'description',
      variantId: 'legacy',
    });
    expect(onEvent).toHaveBeenCalledWith('asset_downloaded', {
      aspects: ['1x1', '9x16'],
      count: 2,
      surface: 'bulk',
      variantId: 'legacy',
    });
    expect(onEvent).toHaveBeenCalledWith('campaign_downloaded', {
      aspects: ['1x1', '9x16'],
      count: 2,
      variantId: 'legacy',
    });
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('switches between generated campaign variants', () => {
    render(
      <ReadyPackage
        assets={[
          {
            aspect: '1x1',
            key: 'users/u/marketing/p/recommended/just_listed.1x1.png',
            url: '/api/marketing/asset?key=recommended',
          },
        ]}
        caption="Recommended caption"
        hashtags={['#recommended']}
        copyPack={{
          description: 'Recommended portal copy',
          socialBlurb: 'Recommended social copy',
          emailTeaser: 'Recommended email copy',
        }}
        campaign={{
          campaignVersion: 2,
          recommendedVariantId: 'recommended',
          recommendation: {
            opportunityType: 'launch_listing',
            score: 86,
            reasons: ['strong_photo'],
          },
          imageTreatment: {
            used: false,
            sourcePhotoKey: null,
            treatedPhotoKey: null,
            preset: null,
            creditKind: null,
          },
          variants: [
            {
              id: 'recommended',
              label: 'Recommended',
              visualStyle: 'warm_lifestyle',
              angle: 'lifestyle_first',
              targetBuyer: 'Owner-occupier',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Best balance of facts and emotion.',
              creative: {
                headline: 'Recommended angle',
                subheadline: 'Recommended subheadline',
                featureBadge: 'Balcony',
                proofLine: '120 m²',
              },
              caption: 'Recommended caption',
              hashtags: ['#recommended'],
              copyPack: {
                description: 'Recommended portal copy',
                socialBlurb: 'Recommended social copy',
                emailTeaser: 'Recommended email copy',
              },
              assets: [
                {
                  aspect: '1x1',
                  key: 'users/u/marketing/p/recommended/just_listed.1x1.png',
                  width: 1080,
                  height: 1080,
                },
              ],
            },
            {
              id: 'emotional',
              label: 'More emotional',
              visualStyle: 'editorial_luxury',
              angle: 'property_first',
              targetBuyer: 'Lifestyle buyer',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Softer story for lifestyle buyers.',
              creative: {
                headline: 'Emotional angle',
                subheadline: 'Emotional subheadline',
                featureBadge: 'Light',
                proofLine: 'Palermo',
              },
              caption: 'Emotional caption',
              hashtags: ['#emotional'],
              copyPack: {
                description: 'Emotional portal copy',
                socialBlurb: 'Emotional social copy',
                emailTeaser: 'Emotional email copy',
              },
              assets: [
                {
                  aspect: '1x1',
                  key: 'users/u/marketing/p/emotional/just_listed.1x1.png',
                  width: 1080,
                  height: 1080,
                },
              ],
            },
            {
              id: 'direct',
              label: 'More direct',
              visualStyle: 'direct_response',
              angle: 'price_first',
              targetBuyer: 'Active buyer',
              selectedPhotoRole: 'hero_exterior',
              recommendationReason: 'Clear price-first pitch for active buyers.',
              creative: {
                headline: 'Direct angle',
                subheadline: 'Direct subheadline',
                featureBadge: 'Tour',
                proofLine: 'USD 350,000',
              },
              caption: 'Direct caption',
              hashtags: ['#direct'],
              copyPack: {
                description: 'Direct portal copy',
                socialBlurb: 'Direct social copy',
                emailTeaser: 'Direct email copy',
              },
              assets: [
                {
                  aspect: '1x1',
                  key: 'users/u/marketing/p/direct/just_listed.1x1.png',
                  width: 1080,
                  height: 1080,
                },
              ],
            },
          ],
        }}
        labels={labels}
      />,
    );

    expect(screen.getByRole('tab', { name: /recommended/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /more emotional/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /more direct/i })).toBeTruthy();
    expect(screen.getByText(/why this works/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /more direct/i }));

    expect(screen.getByDisplayValue('Direct caption')).toBeTruthy();
    expect(screen.getByText('Direct portal copy')).toBeTruthy();
    expect(screen.getByText('Clear price-first pitch for active buyers.')).toBeTruthy();
  });

  it('copies the active campaign variant caption', () => {
    const onEvent = vi.fn();
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <ReadyPackage
        assets={[]}
        caption="Recommended caption"
        hashtags={['#recommended']}
        campaign={{
          campaignVersion: 2,
          recommendedVariantId: 'recommended',
          recommendation: {
            opportunityType: 'launch_listing',
            score: 86,
            reasons: ['strong_photo'],
          },
          imageTreatment: {
            used: false,
            sourcePhotoKey: null,
            treatedPhotoKey: null,
            preset: null,
            creditKind: null,
          },
          variants: [
            {
              id: 'recommended',
              label: 'Recommended',
              visualStyle: 'warm_lifestyle',
              angle: 'lifestyle_first',
              targetBuyer: 'Owner-occupier',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Best balance.',
              creative: {
                headline: 'Recommended angle',
                subheadline: 'Recommended subheadline',
                featureBadge: 'Balcony',
                proofLine: '120 m²',
              },
              caption: 'Recommended caption',
              hashtags: ['#recommended'],
              copyPack: {
                description: 'Recommended portal copy',
                socialBlurb: 'Recommended social copy',
                emailTeaser: 'Recommended email copy',
              },
              assets: [],
            },
            {
              id: 'direct',
              label: 'More direct',
              visualStyle: 'direct_response',
              angle: 'price_first',
              targetBuyer: 'Active buyer',
              selectedPhotoRole: 'hero_exterior',
              recommendationReason: 'Clear price-first pitch.',
              creative: {
                headline: 'Direct angle',
                subheadline: 'Direct subheadline',
                featureBadge: 'Tour',
                proofLine: 'USD 350,000',
              },
              caption: 'Direct caption',
              hashtags: ['#direct'],
              copyPack: {
                description: 'Direct portal copy',
                socialBlurb: 'Direct social copy',
                emailTeaser: 'Direct email copy',
              },
              assets: [],
            },
          ],
        }}
        onEvent={onEvent}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /more direct/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /^copy$/i })[0]!);

    expect(writeText).toHaveBeenCalledWith('Direct caption\n\n#direct');
    expect(onEvent).toHaveBeenCalledWith('variant_selected', {
      variantId: 'direct',
      recommended: false,
      visualStyle: 'direct_response',
      angle: 'price_first',
    });
    expect(onEvent).toHaveBeenCalledWith('caption_copied', {
      surface: 'caption',
      variantId: 'direct',
    });
  });

  it('falls back to WhatsApp when native share is unavailable', () => {
    const open = vi.fn();
    Object.assign(window, { open });
    Object.assign(navigator, { share: undefined, canShare: undefined });

    render(
      <ReadyPackage
        assets={[]}
        caption="Hello"
        hashtags={['#home']}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /share caption/i }));
    expect(open).toHaveBeenCalledWith(
      `https://wa.me/?text=${encodeURIComponent('Hello\n\n#home')}`,
      '_blank',
    );
  });

  it('does not open a second share sheet when the user cancels native share', async () => {
    const abort = new DOMException('cancelled', 'AbortError');
    const share = vi.fn(async () => {
      throw abort;
    });
    const fetch = vi.fn(async () => ({
      blob: async () => new Blob(['png'], { type: 'image/png' }),
    }));
    Object.assign(navigator, { share, canShare: () => true });
    vi.stubGlobal('fetch', fetch);

    render(
      <ReadyPackage
        assets={[
          {
            aspect: '9x16',
            key: 'users/u/marketing/p/a.png',
            url: '/api/marketing/asset?key=a',
          },
        ]}
        caption="Hello"
        hashtags={['#home']}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /share story image/i }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share).toHaveBeenCalledTimes(1);
  });
});
