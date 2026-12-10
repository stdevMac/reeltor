// @vitest-environment happy-dom
import { cleanup, waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeConsent } from '@/lib/consent';
import { ViewTracker } from './_view-tracker';

const fetchSessionUserIdMock = vi.hoisted(() =>
  vi.fn(async (): Promise<string | null> => null),
);

vi.mock('@/lib/client-session-status', () => ({
  fetchSessionUserId: fetchSessionUserIdMock,
  fetchSignedInStatus: async () => false,
}));

describe('listing ViewTracker owner skip', () => {
  let sendBeaconSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    fetchSessionUserIdMock.mockReset();
    fetchSessionUserIdMock.mockResolvedValue(null);
    sendBeaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: sendBeaconSpy,
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('does not probe the session or fire when skip is set', async () => {
    writeConsent('all');
    render(<ViewTracker listingId="listing-1" skip ownerUserId="owner-1" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchSessionUserIdMock).not.toHaveBeenCalled();
    expect(sendBeaconSpy).not.toHaveBeenCalled();
  });

  it('skips the beacon when the signed-in user owns the listing', async () => {
    writeConsent('all');
    fetchSessionUserIdMock.mockResolvedValue('owner-1');
    render(<ViewTracker listingId="listing-owner" ownerUserId="owner-1" />);
    await waitFor(() => {
      expect(fetchSessionUserIdMock).toHaveBeenCalled();
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(sendBeaconSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem('reeltor:view:listing-owner')).toBeNull();
  });

  it('fires for a signed-in visitor who is not the owner', async () => {
    writeConsent('all');
    fetchSessionUserIdMock.mockResolvedValue('buyer-9');
    render(<ViewTracker listingId="listing-buyer" ownerUserId="owner-1" />);
    await waitFor(() => {
      expect(sendBeaconSpy).toHaveBeenCalled();
    });
    const [url] = sendBeaconSpy.mock.calls[0]!;
    expect(url).toBe('/api/listings/listing-buyer/track');
  });

  it('does not probe the session when there is no owner id', async () => {
    writeConsent('all');
    render(<ViewTracker listingId="listing-anon" />);
    await waitFor(() => {
      expect(sendBeaconSpy).toHaveBeenCalled();
    });
    expect(fetchSessionUserIdMock).not.toHaveBeenCalled();
  });

  it('does not probe the session before optional tracking is allowed', async () => {
    render(<ViewTracker listingId="listing-unset" ownerUserId="owner-1" />);
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchSessionUserIdMock).not.toHaveBeenCalled();
    expect(sendBeaconSpy).not.toHaveBeenCalled();
  });
});
