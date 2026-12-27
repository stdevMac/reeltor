'use client';

import { useEffect, useState } from 'react';

/**
 * Success banner for the ?saved=1 redirect. Auto-dismisses after a few
 * seconds and strips the query param (history.replaceState, no navigation)
 * so a manual refresh doesn't resurrect a stale "Saved" message.
 */
export function SavedBanner({
  children,
  className = 'mt-8',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const id = setTimeout(() => {
      setVisible(false);
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('saved')) {
          url.searchParams.delete('saved');
          window.history.replaceState(null, '', url.toString());
        }
      } catch {
        // URL manipulation is cosmetic — losing it changes nothing.
      }
    }, 4000);
    return () => clearTimeout(id);
  }, []);

  if (!visible) return null;
  return (
    <div role="status" className={`${className} rounded-lg border px-3 py-2 text-sm surface-info`}>
      {children}
    </div>
  );
}
