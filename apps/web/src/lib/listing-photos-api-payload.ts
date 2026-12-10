/**
 * GET/POST/PATCH listing-photo JSON hydrates the media manager. Explicit
 * allowlist so classification claim tokens, provider-attempt leases, and
 * listingId cannot leak into the browser bag. Collection GET/POST and
 * PATCH returning column-select via `publicListingPhotoColumns` so those
 * internals never enter the handler. Touch-up / classify / delete load
 * those internals from the DB.
 */

export type PublicListingPhoto = {
  id: string;
  r2Key: string;
  caption: string | null;
  isPublic: boolean;
  orderIndex: number;
  touchedUpR2Key: string | null;
  url: string | null;
  touchedUrl: string | null;
  roomTag: string | null;
  classificationStatus: 'pending' | 'classified' | 'failed';
  classificationError: string | null;
  classifiedAt: string | null;
};

function publicClassificationStatus(
  status: string,
): PublicListingPhoto['classificationStatus'] {
  switch (status) {
    case 'pending':
    case 'classified':
    case 'failed':
      return status;
    default:
      return 'pending';
  }
}

function publicClassifiedAt(
  classifiedAt: Date | string | null | undefined,
): string | null {
  if (classifiedAt == null) return null;
  if (classifiedAt instanceof Date) return classifiedAt.toISOString();
  return classifiedAt;
}

export function toPublicListingPhoto(
  photo: {
    id: string;
    r2Key: string;
    caption: string | null;
    isPublic: boolean;
    orderIndex: number;
    touchedUpR2Key: string | null;
    roomTag: string | null;
    classificationStatus: string;
    classificationError: string | null;
    classifiedAt: Date | string | null;
  },
  urls?: { url?: string | null; touchedUrl?: string | null },
): PublicListingPhoto {
  return {
    id: photo.id,
    r2Key: photo.r2Key,
    caption: photo.caption,
    isPublic: photo.isPublic,
    orderIndex: photo.orderIndex,
    touchedUpR2Key: photo.touchedUpR2Key,
    url: urls?.url ?? null,
    touchedUrl: urls?.touchedUrl ?? null,
    roomTag: photo.roomTag,
    classificationStatus: publicClassificationStatus(photo.classificationStatus),
    classificationError: photo.classificationError,
    classifiedAt: publicClassifiedAt(photo.classifiedAt),
  };
}
