export interface MarketingSelectablePhoto {
  id: string;
  orderIndex: number;
  r2Key: string;
  touchedUpR2Key: string | null;
  roomTag: string | null;
  isPublic: boolean;
}

const ROOM_TAG_SCORE: Record<string, number> = {
  exterior: 70,
  living: 68,
  dining: 62,
  pool: 60,
  balcony: 58,
  kitchen: 52,
  general: 45,
  bedroom: 35,
  office: 32,
  hallway: 20,
  garage: 18,
  bathroom: 12,
  laundry: 10,
  closet: 5,
};

function roomScore(roomTag: string | null): number {
  return ROOM_TAG_SCORE[roomTag ?? 'general'] ?? ROOM_TAG_SCORE.general;
}

function photoScore(photo: MarketingSelectablePhoto): number {
  return (
    roomScore(photo.roomTag) +
    (photo.touchedUpR2Key ? 24 : 0) +
    (photo.isPublic ? 20 : 0) -
    photo.orderIndex / 100
  );
}

export function selectMarketingHeroPhoto<T extends MarketingSelectablePhoto>(
  photos: T[],
  heroPhotoId?: string | null,
): T | null {
  if (photos.length === 0) return null;
  const publicPhotos = photos.filter((photo) => photo.isPublic);
  const candidates = publicPhotos.length > 0 ? publicPhotos : photos;

  if (heroPhotoId) {
    const explicit = candidates.find((photo) => photo.id === heroPhotoId);
    return explicit ?? null;
  }

  return [...candidates].sort((a, b) => {
    const scoreDiff = photoScore(b) - photoScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    return a.orderIndex - b.orderIndex;
  })[0] ?? null;
}

export function marketingHeroPhotoKey(photo: MarketingSelectablePhoto): string {
  return photo.touchedUpR2Key ?? photo.r2Key;
}
