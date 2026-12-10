'use client';

import { useEffect, useState } from 'react';

export function useModalIsolation(active: boolean, portalName: string) {
  const [portalRoot, setPortalRoot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const root = document.createElement('div');
    root.dataset.modalPortal = portalName;
    document.body.appendChild(root);
    setPortalRoot(root);
    return () => root.remove();
  }, [active, portalName]);

  useEffect(() => {
    if (!active || !portalRoot || !portalRoot.isConnected) return;
    const bodyOverflow = document.body.style.overflow;
    const htmlOverflow = document.documentElement.style.overflow;
    const siblings = Array.from(document.body.children)
      .filter((element) => element !== portalRoot)
      .map((element) => ({
        element,
        inert: element.getAttribute('inert'),
        ariaHidden: element.getAttribute('aria-hidden'),
      }));
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    for (const { element } of siblings) {
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
    }
    return () => {
      document.body.style.overflow = bodyOverflow;
      document.documentElement.style.overflow = htmlOverflow;
      for (const { element, inert, ariaHidden } of siblings) {
        if (inert === null) element.removeAttribute('inert');
        else element.setAttribute('inert', inert);
        if (ariaHidden === null) element.removeAttribute('aria-hidden');
        else element.setAttribute('aria-hidden', ariaHidden);
      }
    };
  }, [active, portalRoot]);

  return active && portalRoot?.isConnected ? portalRoot : null;
}
