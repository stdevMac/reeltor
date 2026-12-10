/** Public marketing paths (locale-stripped) where Sales Concierge may render. */
const SALES_WIDGET_ALLOWLIST = [
  '',
  '/',
  '/compare',
  '/about',
] as const;

const SALES_WIDGET_BLOCKLIST = [
  '/sign-in',
  '/sign-up',
  '/privacy',
  '/terms',
  '/r/',
] as const;

export function isSalesConciergePath(strippedPath: string): boolean {
  const trimmed = strippedPath.replace(/\/$/, '');
  const path = trimmed === '' ? '/' : trimmed;
  if (SALES_WIDGET_BLOCKLIST.some((b) => path.startsWith(b))) return false;
  if (path.startsWith('/app')) return false;
  if (path.startsWith('/u/')) return false;
  if (path.startsWith('/p/')) return false;
  return (SALES_WIDGET_ALLOWLIST as readonly string[]).some(
    (allowed) => allowed === path || (allowed === '/' && path === '/'),
  );
}
