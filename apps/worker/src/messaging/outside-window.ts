/** True when a transport/provider error is Meta 131047 (outside 24h window). */
export function isOutsideWindowError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 131047 || code === '131047') return true;
  const name = (err as { name?: unknown }).name;
  if (name === 'OutsideWindowError') return true;
  const message = err instanceof Error ? err.message : String(err);
  return /131047/.test(message);
}
