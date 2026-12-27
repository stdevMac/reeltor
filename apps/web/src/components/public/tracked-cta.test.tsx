// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CONSENT_STORAGE_KEY } from '@/lib/consent';
import {
  OPEN_LISTING_CHAT_EVENT,
  OpenChatCtaButton,
  TrackedVideoCtaLink,
  TrackedWhatsAppLink,
} from './tracked-cta';
import { VideoPlayerV } from '@/app/[locale]/v/[slug]/_components/video-player-v';

vi.mock('next/link', () => ({
  default: ({
    href,
    onClick,
    children,
    ...rest
  }: {
    href: string;
    onClick?: () => void;
    children: React.ReactNode;
  }) => (
    <a href={href} onClick={onClick} {...rest}>
      {children}
    </a>
  ),
}));

describe('tracked public CTAs and VideoPlayerV beacons', () => {
  const sendBeaconMock = vi.fn<(url: string, data?: BodyInit | null) => boolean>(
    () => true,
  );

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(CONSENT_STORAGE_KEY, 'all');
    sendBeaconMock.mockReset();
    sendBeaconMock.mockReturnValue(true);
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: sendBeaconMock,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('TrackedWhatsAppLink fires wa_click unless in demo mode', () => {
    render(
      <>
        <TrackedWhatsAppLink href="https://wa.me/15551112222" listingId="listing-real">
          Real WA
        </TrackedWhatsAppLink>
        <TrackedWhatsAppLink href="https://wa.me/15551112222" listingId="listing-demo" demo>
          Demo WA
        </TrackedWhatsAppLink>
      </>,
    );

    fireEvent.click(screen.getByText('Demo WA'));
    expect(sendBeaconMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Real WA'));
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock.mock.calls[0]?.[0]).toBe('/api/listings/listing-real/track');
  });

  it('OpenChatCtaButton dispatches reeltor:open-listing-chat and fires contact_open', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_LISTING_CHAT_EVENT, listener);
    try {
      render(
        <OpenChatCtaButton listingId="listing-chat-1" label="Ask about this property" />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Ask about this property' }));

      expect(listener).toHaveBeenCalledTimes(1);
      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(sendBeaconMock.mock.calls[0]?.[0]).toBe('/api/listings/listing-chat-1/track');
    } finally {
      window.removeEventListener(OPEN_LISTING_CHAT_EVENT, listener);
    }
  });

  it('TrackedVideoCtaLink fires cta_click to video events API', () => {
    render(
      <TrackedVideoCtaLink href="https://wa.me/1555" videoSlug="tour-123" isWaCta>
        Contact Agent
      </TrackedVideoCtaLink>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Contact Agent' }));
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock.mock.calls[0]?.[0]).toBe('/api/public/videos/tour-123/events');
  });

  it('VideoPlayerV fires video_play and video_complete once and gates aiBadgeLabel', () => {
    const { container } = render(
      <VideoPlayerV
        videoUrl="https://cdn.example.com/tour.mp4"
        videoSlug="tour-456"
        muteLabel="Mute"
        unmuteLabel="Unmute"
        playLabel="Play"
        pauseLabel="Pause"
        aiBadgeLabel={null}
      />,
    );

    expect(container.textContent).not.toContain('AI-generated video');

    const video = container.querySelector('video')!;
    Object.defineProperty(video, 'duration', { configurable: true, value: 10 });
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      writable: true,
      value: 0.5,
    });

    fireEvent.play(video);
    fireEvent.play(video);
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock.mock.calls[0]?.[0]).toBe('/api/public/videos/tour-456/events');

    // Simulate approaching end of loop, then wrapping back to 0.
    video.currentTime = 9.2;
    fireEvent.timeUpdate(video);
    video.currentTime = 0.1;
    fireEvent.timeUpdate(video);
    // Second wrap / ended does not fire again.
    fireEvent.ended(video);
    expect(sendBeaconMock).toHaveBeenCalledTimes(2);
  });
});
