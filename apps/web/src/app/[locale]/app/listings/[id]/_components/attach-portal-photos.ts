/**
 * Finish a portal-link photo import on an existing listing: wait for the worker
 * to scrape the page and download the gallery, then attach the photos. DOM-free
 * so it can be unit-tested; MediaManager drives it from `?photoImportId=`.
 */
export type AttachPortalPhotosOutcome =
  | 'attached'
  | 'no_photos'
  | 'viewer_read_only'
  | 'timeout'
  | 'failed'
  | 'cancelled';

const POLL_MS = 3_000;
const MAX_POLLS = 60;

export async function attachPortalPhotos(
  listingId: string,
  importId: string,
  opts: {
    isCancelled?: () => boolean;
    fetchImpl?: typeof fetch;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<AttachPortalPhotosOutcome> {
  const doFetch = opts.fetchImpl ?? fetch;
  const wait =
    opts.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const cancelled = opts.isCancelled ?? (() => false);
  const id = encodeURIComponent(importId);

  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await wait(POLL_MS);
    if (cancelled()) return 'cancelled';
    let state: { status?: string | null; photoStatus?: string | null };
    try {
      const res = await doFetch(`/api/listings/import-from-url/${id}/status`);
      if (!res.ok) continue;
      state = (await res.json()) as typeof state;
    } catch {
      continue; // transient network failure: the next poll retries
    }
    if (cancelled()) return 'cancelled';
    // `null` is an unknown or foreign import id: it will never resolve.
    if (state.status !== 'pending' && state.status !== 'succeeded') return 'failed';
    if (state.status === 'pending') continue;
    if (state.photoStatus === 'pending' || state.photoStatus === 'downloading') {
      continue;
    }

    try {
      const res = await doFetch(`/api/listings/${listingId}/photos/attach-import`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ importId }),
      });
      if (res.ok) return 'attached';
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (body.error === 'photos_not_ready') continue;
      if (body.error === 'viewer_read_only') return 'viewer_read_only';
      // A finished download with nothing in it is a failed download when the
      // page did list photos, and an empty gallery otherwise.
      if (body.error === 'no_photos' && state.photoStatus !== 'failed') {
        return 'no_photos';
      }
      return 'failed';
    } catch {
      return 'failed';
    }
  }
  return 'timeout';
}
