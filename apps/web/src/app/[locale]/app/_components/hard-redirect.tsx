'use client';

import { useEffect } from 'react';

/** Leave through a full page load instead of the client router. */
export function HardRedirect({ href }: { href: string }) {
  useEffect(() => {
    window.location.replace(href);
  }, [href]);
  return null;
}
