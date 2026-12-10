'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { fetchSignedInStatus } from '@/lib/client-session-status';

/**
 * UX-02 companion: render guest-only chrome (secondary CTAs, "sign in" microcopy)
 * only for anonymous visitors. Hides after hydrate for signed-in users so the
 * cacheable SSR shell can still include the guest default.
 */
export function HydratedGuestSlot({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchSignedInStatus()
      .then((nextSignedIn) => {
        if (!cancelled) setSignedIn(nextSignedIn);
      })
      .catch(() => {
        if (!cancelled) setSignedIn(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (signedIn) return null;
  return <>{children}</>;
}
