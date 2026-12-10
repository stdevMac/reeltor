// Friendly label for an IANA timezone string without shipping a timezone
// database. We use the last path segment (the city), turn underscores into
// spaces, and append the live UTC offset (e.g. "Buenos Aires (GMT-3)").
// Returns null for an unknown/empty value so callers can skip rendering.
export function tzLabel(
  timezone: string | null | undefined,
  at: Date = new Date(),
): string | null {
  if (!timezone) return null;
  const city = timezone.split('/').pop()?.replace(/_/g, ' ') ?? timezone;
  const offset = utcOffsetLabel(timezone, at);
  return offset ? `${city} (${offset})` : city;
}

function utcOffsetLabel(timezone: string, at: Date): string | null {
  try {
    // Intl gives us the short offset name (e.g. "GMT-3") for the zone.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    }).formatToParts(at);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (!name) return null;
    return /^GMT[+-]0{1,2}(?::?00)?$/.test(name) ? 'GMT' : name;
  } catch {
    return null;
  }
}
