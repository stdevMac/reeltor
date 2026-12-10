import { describe, it, expect } from 'vitest';
import { CAROUSEL_MAX_SLIDES, buildCarouselSlidePlan } from './carousel';

const photo = (id: string, roomTag: string | null, order: number) => ({
  id,
  r2Key: `k/${id}.jpg`,
  touchedUpR2Key: null as string | null,
  roomTag,
  orderIndex: order,
});

describe('buildCarouselSlidePlan', () => {
  it('puts the chosen hero first and never repeats it', () => {
    const plan = buildCarouselSlidePlan(
      [
        photo('a', 'kitchen', 1),
        photo('hero', 'living', 0),
        photo('c', 'bedroom', 2),
      ],
      { heroPhotoId: 'hero' },
    );
    expect(plan.map((s) => s.photoId)).toEqual(['hero', 'a', 'c']);
    expect(plan[0]!.index).toBe(0);
  });

  it('caps the deck at CAROUSEL_MAX_SLIDES', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      photo(`p${i}`, 'general', i),
    );
    expect(CAROUSEL_MAX_SLIDES).toBe(6);
    expect(buildCarouselSlidePlan(many, {})).toHaveLength(6);
  });

  it('prefers one photo per distinct room before repeating a room', () => {
    const plan = buildCarouselSlidePlan(
      [
        photo('k1', 'kitchen', 0),
        photo('k2', 'kitchen', 1),
        photo('b1', 'bedroom', 2),
        photo('l1', 'living', 3),
      ],
      {},
    );
    expect(plan.slice(0, 3).map((s) => s.roomTag)).toEqual([
      'kitchen',
      'bedroom',
      'living',
    ]);
  });

  it('prefers the AI-enhanced derivative when one exists', () => {
    const plan = buildCarouselSlidePlan(
      [{ ...photo('a', 'living', 0), touchedUpR2Key: 'k/a.touchup.jpg' }],
      {},
    );
    expect(plan[0]!.r2Key).toBe('k/a.touchup.jpg');
  });

  it('returns an empty plan for a listing with no photos', () => {
    expect(buildCarouselSlidePlan([], {})).toEqual([]);
  });
});
