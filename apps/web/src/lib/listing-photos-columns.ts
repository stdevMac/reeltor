import { listingPhotos } from '@reeltor/db';

/** Media-manager fields only. Claim / provider leases stay in the DB. */
export const publicListingPhotoColumns = {
  id: listingPhotos.id,
  r2Key: listingPhotos.r2Key,
  caption: listingPhotos.caption,
  isPublic: listingPhotos.isPublic,
  orderIndex: listingPhotos.orderIndex,
  touchedUpR2Key: listingPhotos.touchedUpR2Key,
  roomTag: listingPhotos.roomTag,
  classificationStatus: listingPhotos.classificationStatus,
  classificationError: listingPhotos.classificationError,
  classifiedAt: listingPhotos.classifiedAt,
};
