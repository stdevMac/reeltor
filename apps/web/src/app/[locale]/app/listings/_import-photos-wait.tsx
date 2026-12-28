'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

const Wait = createContext({ waiting: false, setWaiting: (_: boolean) => {} });

/**
 * Lets the new-listing form know that the photos of an import are still coming:
 * a listing created before they are here would go without them.
 */
export function ImportPhotosWait({ children }: { children: ReactNode }) {
  const [waiting, setWaiting] = useState(false);
  const value = useMemo(() => ({ waiting, setWaiting }), [waiting]);
  return <Wait.Provider value={value}>{children}</Wait.Provider>;
}

export const useImportPhotosWait = () => useContext(Wait);
