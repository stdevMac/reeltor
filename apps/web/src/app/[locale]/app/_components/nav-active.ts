/**
 * Active-state matching for sidebar and mobile primary tabs.
 *
 * next-intl `usePathname()` returns the path WITHOUT the locale prefix
 * (e.g. "/app/listings"). Prefix matching is intentional so nested listing
 * routes keep "Listings" highlighted — except company listings, which is a
 * separate Team surface at /app/listings/company and must not dual-highlight
 * with primary Listings (UX-02).
 */
export function isNavItemActive(
  pathname: string,
  href: string,
  exact?: boolean,
): boolean {
  if (exact) return pathname === href;
  if (pathname === href) return true;
  if (!pathname.startsWith(`${href}/`)) return false;

  // Company listings is a sibling Team surface, not a nested personal listing.
  if (
    href === '/app/listings' &&
    (pathname === '/app/listings/company' ||
      pathname.startsWith('/app/listings/company/'))
  ) {
    return false;
  }

  return true;
}
