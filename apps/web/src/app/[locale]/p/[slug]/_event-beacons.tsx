'use client';

import { useCallback } from 'react';
import { ShareListingButton } from '@/components/public/share-listing-button';
import { trackListingEvent } from '@/lib/public-tracking';

/**
 * Native share sheet (or copy fallback) that also fires the listing `share`
 * beacon when the buyer consents to optional tracking.
 */
export function ShareListingWithBeacon({
  listingId,
  url,
  title,
  labels,
}: {
  listingId: string;
  url: string;
  title: string;
  labels: { share: string; copied: string };
}) {
  const onShared = useCallback(() => {
    trackListingEvent(listingId, 'share');
  }, [listingId]);

  return <ShareListingButton url={url} title={title} labels={labels} onShared={onShared} />;
}
