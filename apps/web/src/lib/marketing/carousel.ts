/**
 * Carousel slide planning for a marketing post.
 *
 * Carousels outperform single images for real estate because the buyer scrolls
 * THROUGH the property. The plan is deliberately room-diverse: showing three
 * angles of the same kitchen is the failure mode that makes a carousel worse
 * than a single hero shot.
 *
 * This adds NO provider call. The caption and the creative brief already ran for
 * the post; each extra slide is one satori render, so a carousel is still one
 * `post` credit. Media is a bundled by-product, never metered per slide.
 */
export const CAROUSEL_MAX_SLIDES = 6;

export interface CarouselCandidate {
  id: string;
  r2Key: string;
  touchedUpR2Key: string | null;
  roomTag: string | null;
  orderIndex: number;
}

export interface CarouselSlide {
  index: number;
  photoId: string;
  /** The key to render: the AI derivative when one exists, else the original. */
  r2Key: string;
  roomTag: string | null;
}

export interface CarouselPlanOptions {
  heroPhotoId?: string | null;
  maxSlides?: number;
}

export function buildCarouselSlidePlan(
  photos: CarouselCandidate[],
  options: CarouselPlanOptions,
): CarouselSlide[] {
  const max = options.maxSlides ?? CAROUSEL_MAX_SLIDES;
  if (photos.length === 0 || max <= 0) return [];

  const ordered = [...photos].sort((a, b) => a.orderIndex - b.orderIndex);
  const picked: CarouselCandidate[] = [];
  const usedIds = new Set<string>();
  const usedRooms = new Set<string>();

  const take = (photo: CarouselCandidate) => {
    if (usedIds.has(photo.id) || picked.length >= max) return;
    picked.push(photo);
    usedIds.add(photo.id);
    if (photo.roomTag) usedRooms.add(photo.roomTag);
  };

  // 1. The agent-chosen hero always leads the deck.
  const hero = options.heroPhotoId
    ? ordered.find((p) => p.id === options.heroPhotoId)
    : undefined;
  if (hero) take(hero);

  // 2. One photo per unseen room, in listing order.
  for (const photo of ordered) {
    if (picked.length >= max) break;
    if (photo.roomTag && usedRooms.has(photo.roomTag)) continue;
    take(photo);
  }

  // 3. Backfill with whatever is left rather than ship a two-slide carousel.
  for (const photo of ordered) {
    if (picked.length >= max) break;
    take(photo);
  }

  return picked.map((photo, index) => ({
    index,
    photoId: photo.id,
    r2Key: photo.touchedUpR2Key ?? photo.r2Key,
    roomTag: photo.roomTag,
  }));
}
