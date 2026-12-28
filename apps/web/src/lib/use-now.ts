import { useEffect, useState } from 'react';

/**
 * The current time in ms, ticking every minute. The first render uses the
 * server's clock: reading Date.now() while rendering can fall on the other side
 * of a boundary in the browser, and React then throws the server HTML away.
 */
export function useNow(serverNowIso: string): number {
  const [now, setNow] = useState(() => Date.parse(serverNowIso));
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
