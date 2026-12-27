/**
 * Pure helpers behind the photo drag-reorder UI. Kept DOM-free so they can be
 * unit-tested under the node test environment; the dnd-kit wiring in
 * photo-manager.tsx calls these on drag-end.
 */

/** Move the item with id `activeId` to the slot occupied by `overId`. */
export function applyReorder<T extends { id: string }>(
  items: T[],
  activeId: string,
  overId: string,
): T[] {
  if (activeId === overId) return items;
  const from = items.findIndex((i) => i.id === activeId);
  const to = items.findIndex((i) => i.id === overId);
  if (from === -1 || to === -1) return items;
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  if (!moved) return items;
  next.splice(to, 0, moved);
  return next;
}

/**
 * Persist the new order to the existing bulk-reorder endpoint. Returns true on
 * success so the caller can revert an optimistic update on failure. `fetchImpl`
 * is injectable for testing.
 */
export async function persistPhotoOrder(
  listingId: string,
  photoIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchImpl(`/api/listings/${listingId}/photos/reorder`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ photoIds }),
  }).catch(() => null);
  return res?.ok ?? false;
}
