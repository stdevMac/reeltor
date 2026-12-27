function offsetAt(timeZone: string, at: Date): string {
  return (
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value ?? ''
  );
}

/**
 * Maps a browser zone to one of `allowed`. Browsers report aliases
 * ("America/Buenos_Aires") and zones outside the curated list
 * ("America/Detroit"), so fall back to an entry with the same city, then to one
 * that keeps the same clock all year.
 */
export function closestTimezone<T extends string>(
  timezone: string,
  allowed: readonly T[],
  now = new Date(),
): T | null {
  const exact = allowed.find((zone) => zone === timezone);
  if (exact) return exact;
  try {
    const months = Array.from(
      { length: 12 },
      (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 15)),
    );
    const clock = (zone: string) => months.map((at) => offsetAt(zone, at)).join();
    const target = clock(timezone);
    const same = allowed.filter((zone) => clock(zone) === target);
    const city = timezone.split('/').at(-1);
    return same.find((zone) => zone.endsWith(`/${city}`)) ?? same[0] ?? null;
  } catch {
    return null;
  }
}
