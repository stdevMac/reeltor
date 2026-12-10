/**
 * Exact registrable-domain host matching for scraper canHandle.
 *
 * H3a: open-TLD regexes matched lookalikes (`zonaprop.evil.com`, `bayut.xyz`).
 * Match only known domains: host equals the domain or is a subdomain of it.
 * Never use open `[a-z]{2,}` TLD wildcards for portal allowlists.
 */

/** True if `host` equals `domain` or is a subdomain of it (case-insensitive). */
export function hostMatchesDomain(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/** True if `host` belongs to any domain in the allowlist. */
export function hostInAllowlist(
  host: string,
  domains: readonly string[],
): boolean {
  return domains.some((d) => hostMatchesDomain(host, d));
}

/**
 * Parse URL hostname and check against an exact domain allowlist.
 * Invalid URLs return false.
 */
export function urlHostInAllowlist(
  url: string,
  domains: readonly string[],
): boolean {
  try {
    return hostInAllowlist(new URL(url).hostname, domains);
  } catch {
    return false;
  }
}
