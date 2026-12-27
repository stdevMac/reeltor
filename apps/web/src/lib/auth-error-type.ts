/**
 * `type` of an Auth.js error (AccessDenied, Configuration, ...), or null for
 * anything else. Next.js redirects are also thrown and carry a `digest`, so they
 * must pass through untouched.
 */
export function authErrorType(err: unknown): string | null {
  if (!(err instanceof Error) || 'digest' in err) return null;
  const type = (err as { type?: unknown }).type;
  return typeof type === 'string' && type ? type : null;
}
