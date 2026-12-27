// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSENT_STORAGE_KEY } from '@/lib/consent';
import { trackListingEvent, trackVideoEvent } from './public-tracking';

describe('public-tracking', () => {
  const sendBeaconMock = vi.fn<(url: string, data?: BodyInit | null) => boolean>(
    () => true,
  );
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

  beforeEach(() => {
    window.localStorage.clear();
    sendBeaconMock.mockReset();
    sendBeaconMock.mockReturnValue(true);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: sendBeaconMock,
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('skips listing and video beacons when optional tracking consent is unset or essential', () => {
    expect(trackListingEvent('listing-1', 'wa_click')).toBe(false);
    expect(trackVideoEvent('vid-slug', 'video_play')).toBe(false);

    window.localStorage.setItem(CONSENT_STORAGE_KEY, 'essential');
    expect(trackListingEvent('listing-1', 'contact_open')).toBe(false);
    expect(trackVideoEvent('vid-slug', 'cta_click')).toBe(false);

    expect(sendBeaconMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fires listing beacon via sendBeacon when consent is all and dedupes for 1h', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-01T12:00:00.000Z'));
    window.localStorage.setItem(CONSENT_STORAGE_KEY, 'all');

    expect(trackListingEvent('listing-1', 'wa_click')).toBe(true);
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock.mock.calls[0]?.[0]).toBe('/api/listings/listing-1/track');
    expect(window.localStorage.getItem('reeltor:wa_click:listing-1')).toBeTruthy();

    // Second click within 1h is deduped.
    expect(trackListingEvent('listing-1', 'wa_click')).toBe(false);
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);

    // Different event kind on same listing fires immediately.
    expect(trackListingEvent('listing-1', 'contact_open')).toBe(true);
    expect(sendBeaconMock).toHaveBeenCalledTimes(2);

    // After 1h + 1ms, same kind fires again.
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    expect(trackListingEvent('listing-1', 'wa_click')).toBe(true);
    expect(sendBeaconMock).toHaveBeenCalledTimes(3);
  });

  it('falls back to fetch with keepalive when sendBeacon is unavailable or returns false', () => {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, 'all');
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: undefined,
    });

    expect(trackListingEvent('listing-2', 'video_play')).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/listings/listing-2/track',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        body: JSON.stringify({ kind: 'video_play' }),
      }),
    );

    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: vi.fn(() => false),
    });
    expect(trackVideoEvent('my-video', 'cta_click')).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/public/videos/my-video/events',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        body: JSON.stringify({ event: 'cta_click' }),
      }),
    );
  });
});
