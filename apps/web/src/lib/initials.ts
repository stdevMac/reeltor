// Monogram initials for avatar placeholders. Shared by the public agent
// profile (/u) and the listing share page (/p) so a buyer sees the same
// two-letter monogram ("MA") on both — previously /p showed a lone first
// letter ("M") while /u showed the richer form, an avoidable inconsistency.
//
// Rules: single-word names take the first two letters ("Marcos" → "MA");
// multi-word names take first + last initials ("Maria Morales" → "MM").
// Non-letter characters are stripped first so punctuation/numbers never leak
// into the monogram. Empty or letterless input degrades to a middot.
export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.replace(/[^\p{L}]/gu, ''))
    .filter(Boolean);
  if (parts.length === 0) return '·';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}
