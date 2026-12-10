import { describe, expect, it, vi } from 'vitest';
import { applyReorder, persistPhotoOrder } from './photo-reorder';

const photos = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('applyReorder', () => {
  it('moves the active item to the over position', () => {
    expect(applyReorder(photos, 'a', 'c').map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });
  it('returns the same order when active === over', () => {
    expect(applyReorder(photos, 'b', 'b').map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });
  it('returns the same order when an id is unknown', () => {
    expect(applyReorder(photos, 'a', 'zzz').map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('persistPhotoOrder', () => {
  it('PATCHes the reorder endpoint with the photoIds and returns true on ok', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true } as Response);
    const ok = await persistPhotoOrder(
      'list_1',
      ['c', 'a', 'b'],
      fetchImpl as unknown as typeof fetch,
    );
    expect(ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/listings/list_1/photos/reorder',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ photoIds: ['c', 'a', 'b'] }),
      },
    );
  });
  it('returns false when the response is not ok', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false } as Response);
    const ok = await persistPhotoOrder(
      'list_1',
      ['a'],
      fetchImpl as unknown as typeof fetch,
    );
    expect(ok).toBe(false);
  });
});
