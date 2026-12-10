export function marketingShareText(
  caption: string,
  hashtags: string[],
): string {
  return [caption.trim(), hashtags.join(' ').trim()]
    .filter((part) => part.length > 0)
    .join('\n\n');
}

export function assetProxyUrl(key: string): string {
  return `/api/marketing/asset?key=${encodeURIComponent(key)}`;
}

export function listingPhotoProxyUrl(photoId: string): string {
  return `/api/marketing/photo?photoId=${encodeURIComponent(photoId)}`;
}

/** Deep link into Marketing with optional listing + template prefill. */
export function marketingPageHref(
  locale: string,
  params?: { listingId?: string; template?: string },
): string {
  const qs = new URLSearchParams();
  if (params?.listingId) qs.set('listing', params.listingId);
  if (params?.template) qs.set('template', params.template);
  const query = qs.toString();
  return `/${locale}/app/marketing${query ? `?${query}` : ''}`;
}
