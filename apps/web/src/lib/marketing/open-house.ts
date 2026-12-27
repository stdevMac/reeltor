import { normalizePostLanguage, type PostLang } from './language';

/**
 * Human form of the `datetime-local` value the studio stores for an open house
 * ("2026-10-01T18:00"). It is the wall-clock time the agent typed, with no zone,
 * so it is formatted as-is. Free text is returned untouched.
 */
export function formatOpenHouseWhen(
  value: string | undefined,
  language: PostLang | string,
): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value ?? '');
  if (!match) return value;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number, number, number, number, number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const text = new Intl.DateTimeFormat(normalizePostLanguage(language), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}
