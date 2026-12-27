// A7: post-auth destination carried through the sign-in bounce. Pure and
// unit-tested (tests/callback-url.test.ts) because a lax check here is an
// open redirect: only same-origin relative paths survive.
export function sanitizeCallbackUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw || raw.length > 2000) return null;
  // Must be a relative path: starts with "/" but not "//" (protocol-relative).
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  // Backslashes and control chars are browser-dependent redirect smuggling.
  if (/[\\\r\n\0]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, 'https://relative.invalid');
  } catch {
    return null;
  }
  if (parsed.origin !== 'https://relative.invalid') return null;
  // Dot segments collapse during parsing: "/..//evil.test" comes back with the
  // pathname "//evil.test", which a browser follows as protocol-relative.
  if (parsed.pathname.startsWith('//')) return null;
  return parsed.pathname + parsed.search;
}
