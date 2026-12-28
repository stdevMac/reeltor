import { describe, expect, it } from 'vitest';
import { marketingHeroPhotoKey, selectMarketingHeroPhoto } from './photo-selection';

function photo(
  id: string,
  overrides: Partial<{
    orderIndex: number;
    r2Key: string;
    touchedUpR2Key: string | null;
    roomTag: string | null;
    isPublic: boolean;
  }> = {},
) {
  return {
    id,
    orderIndex: overrides.orderIndex ?? 0,
    r2Key: overrides.r2Key ?? `${id}.jpg`,
    touchedUpR2Key: overrides.touchedUpR2Key ?? null,
    roomTag: overrides.roomTag ?? null,
    isPublic: overrides.isPublic ?? true,
  };
}

describe('selectMarketingHeroPhoto', () => {
  it('keeps an explicit public hero photo override', () => {
    const selected = selectMarketingHeroPhoto(
      [
        photo('living', { roomTag: 'living', touchedUpR2Key: 'living-ai.png' }),
        photo('manual', { roomTag: 'bathroom', orderIndex: 5 }),
      ],
      'manual',
    );

    expect(selected?.id).toBe('manual');
  });

  it('prefers touched-up public hero-room photos over the first upload', () => {
    const selected = selectMarketingHeroPhoto([
      photo('bath', { roomTag: 'bathroom', orderIndex: 0 }),
      photo('living', {
        roomTag: 'living',
        orderIndex: 2,
        touchedUpR2Key: 'living-ai.png',
      }),
      photo('kitchen', { roomTag: 'kitchen', orderIndex: 1 }),
    ]);

    expect(selected?.id).toBe('living');
    expect(marketingHeroPhotoKey(selected!)).toBe('living-ai.png');
  });

  it('keeps a strong public hero room ahead of touched-up utility-room photos', () => {
    const selected = selectMarketingHeroPhoto([
      photo('bathroom-ai', {
        roomTag: 'bathroom',
        orderIndex: 0,
        touchedUpR2Key: 'bathroom-ai.png',
      }),
      photo('living-original', {
        roomTag: 'living',
        orderIndex: 4,
      }),
      photo('closet-ai', {
        roomTag: 'closet',
        orderIndex: 1,
        touchedUpR2Key: 'closet-ai.png',
      }),
    ]);

    expect(selected?.id).toBe('living-original');
    expect(marketingHeroPhotoKey(selected!)).toBe('living-original.jpg');
  });

  it('does not default to private photos when public options exist', () => {
    const selected = selectMarketingHeroPhoto([
      photo('private-pool', {
        roomTag: 'pool',
        touchedUpR2Key: 'private-pool-ai.png',
        isPublic: false,
      }),
      photo('public-exterior', { roomTag: 'exterior', orderIndex: 3 }),
    ]);

    expect(selected?.id).toBe('public-exterior');
  });

  it('falls back to upload order when classification is unavailable', () => {
    const selected = selectMarketingHeroPhoto([
      photo('second', { orderIndex: 2 }),
      photo('first', { orderIndex: 0 }),
    ]);

    expect(selected?.id).toBe('first');
  });

  it('never picks a photo the agent hid, even when it is the only one', () => {
    const hidden = photo('hidden', { isPublic: false });
    expect(selectMarketingHeroPhoto([hidden])).toBeNull();
    expect(selectMarketingHeroPhoto([hidden], 'hidden')).toBeNull();
  });
});
