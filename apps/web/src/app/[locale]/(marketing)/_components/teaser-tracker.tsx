'use client';
import { useEffect, useRef } from 'react';
import { trackAnon } from '@/lib/anon-id';
import { allowsOptionalTracking, subscribeConsent } from '@/lib/consent';

/**
 * Fire-and-forget pre-signup engagement beacon. Renders nothing. Mounted in
 * the marketing hero next to <HeroChat>, the CSS-animated WhatsApp demo that
 * IS the anonymous "taste" — this just measures that it was seen. Shares the
 * rt_anon id helper with the public /try demo.
 *
 * Consent-gated: trackAnon itself no-ops without `all`, and we re-check on
 * consent changes so Accept-all mid-session still records one teaser_play.
 */
export function TeaserTracker() {
  const fired = useRef(false);
  useEffect(() => {
    const tryFire = () => {
      if (fired.current) return;
      if (!allowsOptionalTracking()) return;
      fired.current = true;
      trackAnon('teaser_play');
    };
    tryFire();
    return subscribeConsent(tryFire);
  }, []);
  return null;
}
