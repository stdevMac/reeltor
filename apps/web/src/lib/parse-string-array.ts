// Amenities (and similar free-tag fields) travel between client and server as
// a JSON-encoded string array in a hidden form input or a search param. A
// crafted or buggy request can send malformed JSON; parse defensively so a
// SyntaxError never escapes into a server action's catch block (which assumes
// a ZodError) or crashes a page render. Anything that isn't a clean array of
// strings degrades to an empty list.
export function parseStringArray(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return [];
  }
}
