/**
 * Pick the listing's own gallery on a Navent page (Zonaprop, Inmuebles24, Imovelweb),
 * where photo paths are grouped per posting and other postings are embedded too.
 *
 * The id in the page's own address comes first: other postings on the page carry
 * a "postingId" too. When the id is known, only its group counts, because no
 * photos are better than another home's. Without an id, the largest group wins.
 */
export function pickOwnGallery<T extends { ids: readonly string[] }>(
  html: string,
  groups: ReadonlyMap<string, T>,
  url = '',
): { prefix: string; group: T } | null {
  const selfId =
    html.match(/(?:rel="canonical"|property="og:url")[^>]{0,400}?-(\d{6,12})\.html/)?.[1] ??
    url.match(/-(\d{6,})\.html/)?.[1] ??
    html.match(/"posting(?:Id|_id)":\s?"?(\d+)/)?.[1];
  // Some CDNs split the id into path pieces: /55/51/23/45/.
  const isOwn = (prefix: string): boolean =>
    selfId !== undefined &&
    (prefix.split('/').includes(selfId) ||
      (selfId.length >= 6 && prefix.replace(/\//g, '').endsWith(selfId)));

  let best: { prefix: string; group: T } | null = null;
  for (const [prefix, group] of groups) {
    if (selfId !== undefined && !isOwn(prefix)) continue;
    if (!best || group.ids.length > best.group.ids.length) best = { prefix, group };
  }
  return best;
}
