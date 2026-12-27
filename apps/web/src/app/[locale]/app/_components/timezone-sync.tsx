'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { adoptBrowserTimezoneAction } from '../availability/_actions';

/**
 * Rendered only while the agent has no timezone. Saves the browser's zone, so
 * bookings, "today" and message times are right without visiting Availability.
 */
export function TimezoneSync() {
  const router = useRouter();
  useEffect(() => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return;
    adoptBrowserTimezoneAction(timezone)
      .then((saved) => {
        if (saved) router.refresh();
      })
      .catch(() => undefined);
  }, [router]);
  return null;
}
