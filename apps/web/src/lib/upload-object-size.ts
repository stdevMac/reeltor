import { getObjectSize } from '@reeltor/storage-notify/r2';

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export type UploadedObjectSizeCheck =
  | { ok: true; sizeBytes: number }
  | {
      ok: false;
      error: 'file_too_large';
      status: 413;
      maxBytes: number;
      gotBytes: number;
    }
  | { ok: false; error: 'upload_not_found'; status: 400 };

export async function checkUploadedObjectSize(
  key: string,
  maxBytes = MAX_UPLOAD_BYTES,
): Promise<UploadedObjectSizeCheck> {
  const sizeBytes = await getObjectSize(key);
  if (sizeBytes === null) {
    return { ok: false, error: 'upload_not_found', status: 400 };
  }
  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes,
      gotBytes: sizeBytes,
    };
  }
  return { ok: true, sizeBytes };
}
