'use client';

import { useEffect } from 'react';
import { allowsOptionalTracking, subscribeConsent } from '@/lib/consent';

function postPageView(slug: string): void {
  if (!allowsOptionalTracking()) return;
  void fetch(`/api/public/videos/${slug}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'page_view' }),
  }).catch(() => {});
}

export function TrackPageView({ slug }: { slug: string }) {
  useEffect(() => {
    postPageView(slug);
    return subscribeConsent(() => postPageView(slug));
  }, [slug]);
  return null;
}
