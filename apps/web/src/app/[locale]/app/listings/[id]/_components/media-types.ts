/** The photo shape returned by GET /api/listings/[id]/photos. */
export interface Photo {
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
}
