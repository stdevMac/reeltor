// @vitest-environment happy-dom
//
// AI-enhanced badge (AI Compliance D2a). The public photo gallery must
// surface an "AI-enhanced" chip on any photo whose source was touched up by
// the AI pipeline (isAiEnhanced=true) and stay silent otherwise. The listing
// video player must always carry an "AI-generated video" badge.
//
// These are client components that read `useTranslations('publicSite')`. We
// mock `next-intl` to resolve keys straight out of the real en catalog from
// `@reeltor/i18n`, so a missing/renamed key fails the test loudly.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };

type AnyMessages = Record<string, unknown>;

function resolve(messages: AnyMessages, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, messages);
}

vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (
    key: string,
    vars?: Record<string, string | number>,
  ) => {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    const value = resolve(enMessages as AnyMessages, fullKey);
    if (typeof value !== 'string') {
      throw new Error(`missing translation key ${fullKey}`);
    }
    return value.replace(/\{(\w+)\}/g, (_match, name: string) =>
      String(vars?.[name] ?? `{${name}}`),
    );
  },
}));

// Import AFTER the mock so the components pick up the stubbed hook.
import {
  ListingGallery,
  type GalleryPhoto,
  type GalleryLabels,
} from '../src/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery';
import { VideoPlayerV } from '../src/app/[locale]/v/[slug]/_components/video-player-v';
import { VideoHero } from '../src/app/[locale]/p/[slug]/_video-hero';
import { PhotoGallery } from '../src/app/[locale]/p/[slug]/_photo-gallery';

const AI_BADGE = resolve(enMessages as AnyMessages, 'publicSite.aiEnhancedBadge') as string;
const AI_VIDEO_BADGE = resolve(enMessages as AnyMessages, 'publicSite.aiVideoBadge') as string;

const labels: GalleryLabels = {
  openLabel: 'Open',
  closeLabel: 'Close',
  prevLabel: 'Previous',
  nextLabel: 'Next',
  roomTagLabels: {},
  allFilterLabel: 'All',
};

function photo(over: Partial<GalleryPhoto>): GalleryPhoto {
  return {
    id: 'p1',
    url: 'https://example.com/p1.jpg',
    caption: null,
    roomTag: null,
    isAiEnhanced: false,
    ...over,
  };
}

afterEach(() => {
  cleanup();
});

describe('AI-enhanced photo badge — listing gallery', () => {
  it('shows the AI-enhanced badge on the hero when the active photo is touched up', () => {
    const { container } = render(
      <ListingGallery
        photos={[photo({ id: 'p1', isAiEnhanced: true })]}
        titleFallback="Test listing"
        labels={labels}
      />,
    );
    expect(container.textContent).toContain(AI_BADGE);
  });

  it('does NOT show the badge when no photo is touched up', () => {
    const { container } = render(
      <ListingGallery
        photos={[photo({ id: 'p1', isAiEnhanced: false })]}
        titleFallback="Test listing"
        labels={labels}
      />,
    );
    expect(container.textContent).not.toContain(AI_BADGE);
  });

  it('names each thumbnail button with its visible photo position', () => {
    render(
      <ListingGallery
        photos={[
          photo({ id: 'p1', caption: 'Living room' }),
          photo({ id: 'p2', caption: 'Bedroom' }),
        ]}
        titleFallback="Test listing"
        labels={labels}
      />,
    );

    expect(
      document.querySelector('button[aria-label="Open photo 1 of 2"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('button[aria-label="Open photo 2 of 2"]'),
    ).not.toBeNull();
  });

  it('opens the lightbox at the clicked thumbnail instead of only selecting it', () => {
    render(
      <ListingGallery
        photos={[
          photo({ id: 'p1', caption: 'Living room' }),
          photo({ id: 'p2', caption: 'Bedroom' }),
        ]}
        titleFallback="Test listing"
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open photo 2 of 2' }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('2 / 2')).toBeTruthy();
  });
});

describe('AI-generated video badge — listing video player', () => {
  it('always renders the AI-generated video badge', () => {
    const { container } = render(
      <VideoPlayerV
        videoUrl="https://example.com/v.mp4"
        muteLabel="Mute"
        unmuteLabel="Unmute"
        playLabel="Play"
        pauseLabel="Pause"
        aiBadgeLabel={AI_VIDEO_BADGE}
      />,
    );
    expect(container.textContent).toContain(AI_VIDEO_BADGE);
  });
});

describe('AI-generated video badge — /p/[slug] VideoHero', () => {
  it('renders the badge on the direct-R2 video branch', () => {
    const { container } = render(
      <VideoHero
        videoUrl="https://example.com/v.mp4"
        listingId="listing-1"
        title="Palermo loft"
        muteLabel="Mute"
        unmuteLabel="Unmute"
        playLabel="Play"
        pauseLabel="Pause"
        aiBadgeLabel={AI_VIDEO_BADGE}
      />,
    );
    expect(container.textContent).toContain(AI_VIDEO_BADGE);
  });

  it('renders the badge on the streamable-iframe branch', () => {
    const { container } = render(
      <VideoHero
        streamableUrl="https://streamable.com/abc123"
        listingId="listing-2"
        title="Palermo loft"
        muteLabel="Mute"
        unmuteLabel="Unmute"
        playLabel="Play"
        pauseLabel="Pause"
        aiBadgeLabel={AI_VIDEO_BADGE}
      />,
    );
    expect(container.textContent).toContain(AI_VIDEO_BADGE);
  });
});

describe('AI-enhanced photo badge — /p/[slug] PhotoGallery tiles', () => {
  it('renders the badge label on a tile whose photo is AI-enhanced', () => {
    const { container } = render(
      <PhotoGallery
        photos={[{ id: 'p1', url: 'https://example.com/p1.jpg', caption: null, roomTag: null, isAiEnhanced: true }]}
        titleFallback="Test listing"
      />,
    );
    expect(container.textContent).toContain(AI_BADGE);
  });

  it('does NOT render the badge on a tile whose photo is not AI-enhanced', () => {
    const { container } = render(
      <PhotoGallery
        photos={[{ id: 'p2', url: 'https://example.com/p2.jpg', caption: null, roomTag: null, isAiEnhanced: false }]}
        titleFallback="Test listing"
      />,
    );
    expect(container.textContent).not.toContain(AI_BADGE);
  });

  it('names each grid photo button with its photo position', () => {
    render(
      <PhotoGallery
        photos={[
          { id: 'p1', url: 'https://example.com/p1.jpg', caption: null, roomTag: null, isAiEnhanced: false },
          { id: 'p2', url: 'https://example.com/p2.jpg', caption: null, roomTag: null, isAiEnhanced: false },
        ]}
        titleFallback="Test listing"
      />,
    );

    expect(
      document.querySelector('button[aria-label="Open photo 1 of 2"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('button[aria-label="Open photo 2 of 2"]'),
    ).not.toBeNull();
  });
});
