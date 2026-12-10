import { describe, expect, it, vi } from 'vitest';

const getObjectSizeMock = vi.hoisted(() => vi.fn());

vi.mock('@reeltor/storage-notify/r2', () => ({
  getObjectSize: getObjectSizeMock,
}));

import {
  MAX_UPLOAD_BYTES,
  checkUploadedObjectSize,
} from './upload-object-size';

describe('checkUploadedObjectSize', () => {
  it('allows an uploaded object within the cap', async () => {
    getObjectSizeMock.mockResolvedValueOnce(1024);

    await expect(checkUploadedObjectSize('uploads/u/x.jpg')).resolves.toEqual({
      ok: true,
      sizeBytes: 1024,
    });
  });

  it('rejects an uploaded object over the cap', async () => {
    getObjectSizeMock.mockResolvedValueOnce(MAX_UPLOAD_BYTES + 1);

    await expect(checkUploadedObjectSize('uploads/u/x.jpg')).resolves.toEqual({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: MAX_UPLOAD_BYTES,
      gotBytes: MAX_UPLOAD_BYTES + 1,
    });
  });

  it('rejects an uploaded object whose size cannot be verified', async () => {
    getObjectSizeMock.mockResolvedValueOnce(null);

    await expect(checkUploadedObjectSize('uploads/u/missing.jpg')).resolves.toEqual({
      ok: false,
      error: 'upload_not_found',
      status: 400,
    });
  });
});
