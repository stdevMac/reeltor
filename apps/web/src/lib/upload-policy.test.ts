import { describe, expect, it } from 'vitest';
import {
  MAX_LISTING_PHOTO_BYTES,
  MAX_LISTING_PHOTOS,
  declaredMimeMatchesFilename,
  evaluatePhotoAttachment,
  extensionOfKey,
  isAllowedPhotoContentType,
  photoFileContentType,
  mimeMatchesExtension,
  photoAttachErrorBody,
} from './upload-policy';

const baseMeta = {
  sizeBytes: 1024,
  contentType: 'image/jpeg',
  checksum: 'abc123',
  lastModified: new Date('2026-07-10T00:00:00Z'),
};

describe('upload-policy helpers', () => {
  it('allowlists only jpeg/png/webp for listing photos', () => {
    expect(isAllowedPhotoContentType('image/jpeg')).toBe(true);
    expect(isAllowedPhotoContentType('image/png; charset=binary')).toBe(true);
    expect(isAllowedPhotoContentType('image/webp')).toBe(true);
    expect(isAllowedPhotoContentType('image/heic')).toBe(false);
    expect(isAllowedPhotoContentType('text/html')).toBe(false);
    expect(isAllowedPhotoContentType(null)).toBe(false);
  });

  it('matches MIME to extension (and rejects mismatches)', () => {
    expect(extensionOfKey('uploads/u/x-photo.jpg')).toBe('jpg');
    expect(mimeMatchesExtension('image/jpeg', 'uploads/u/x.jpg')).toBe(true);
    expect(mimeMatchesExtension('image/png', 'uploads/u/x.png')).toBe(true);
    expect(mimeMatchesExtension('image/jpeg', 'uploads/u/x.png')).toBe(false);
    expect(mimeMatchesExtension('image/webp', 'uploads/u/x.jpg')).toBe(false);
    expect(declaredMimeMatchesFilename('image/jpeg', 'photo.jpg')).toBe(true);
    expect(declaredMimeMatchesFilename('image/jpeg', 'photo.png')).toBe(false);
    // Non-photo types pass through (route allowlist owns them).
    expect(declaredMimeMatchesFilename('video/mp4', 'clip.mp4')).toBe(true);
  });
});

describe('evaluatePhotoAttachment', () => {
  it('rejects foreign / unowned keys', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: false,
        metadata: baseMeta,
        r2Key: 'uploads/other/x.jpg',
        existingPhotoCount: 0,
        existingKeys: [],
      }),
    ).toEqual({ ok: false, error: 'invalid_key', status: 400 });
  });

  it('rejects missing objects', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: null,
        r2Key: 'uploads/u/missing.jpg',
        existingPhotoCount: 0,
        existingKeys: [],
      }),
    ).toEqual({ ok: false, error: 'upload_not_found', status: 400 });
  });

  it('rejects content length above the photo limit', () => {
    const result = evaluatePhotoAttachment({
      ownsKey: true,
      metadata: { ...baseMeta, sizeBytes: MAX_LISTING_PHOTO_BYTES + 1 },
      r2Key: 'uploads/u/huge.jpg',
      existingPhotoCount: 0,
      existingKeys: [],
    });
    expect(result).toEqual({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: MAX_LISTING_PHOTO_BYTES,
      gotBytes: MAX_LISTING_PHOTO_BYTES + 1,
    });
  });

  it('rejects disallowed MIME types', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: { ...baseMeta, contentType: 'text/html' },
        r2Key: 'uploads/u/x.jpg',
        existingPhotoCount: 0,
        existingKeys: [],
      }),
    ).toEqual({ ok: false, error: 'invalid_content_type', status: 400 });
  });

  it('rejects MIME/extension mismatches', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: { ...baseMeta, contentType: 'image/png' },
        r2Key: 'uploads/u/x.jpg',
        existingPhotoCount: 0,
        existingKeys: [],
      }),
    ).toEqual({ ok: false, error: 'mime_extension_mismatch', status: 400 });
  });

  it('rejects when the listing photo cap is reached', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: baseMeta,
        r2Key: 'uploads/u/x.jpg',
        existingPhotoCount: MAX_LISTING_PHOTOS,
        existingKeys: [],
      }),
    ).toEqual({
      ok: false,
      error: 'photo_cap_exceeded',
      status: 400,
      maxPhotos: MAX_LISTING_PHOTOS,
    });
  });

  it('rejects duplicate keys and checksums', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: baseMeta,
        r2Key: 'uploads/u/dup.jpg',
        existingPhotoCount: 1,
        existingKeys: ['uploads/u/dup.jpg'],
      }),
    ).toEqual({ ok: false, error: 'duplicate_key', status: 409 });

    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: baseMeta,
        r2Key: 'uploads/u/new.jpg',
        existingPhotoCount: 1,
        existingKeys: ['uploads/u/other.jpg'],
        existingChecksums: ['abc123'],
      }),
    ).toEqual({ ok: false, error: 'duplicate_checksum', status: 409 });
  });

  it('accepts a valid image within limits', () => {
    expect(
      evaluatePhotoAttachment({
        ownsKey: true,
        metadata: baseMeta,
        r2Key: 'uploads/u/ok.jpg',
        existingPhotoCount: 0,
        existingKeys: [],
      }),
    ).toEqual({
      ok: true,
      sizeBytes: 1024,
      contentType: 'image/jpeg',
      checksum: 'abc123',
    });
  });

  it('shapes error bodies for API responses', () => {
    expect(
      photoAttachErrorBody({
        ok: false,
        error: 'file_too_large',
        status: 413,
        maxBytes: 10,
        gotBytes: 11,
      }),
    ).toEqual({ error: 'file_too_large', maxBytes: 10, gotBytes: 11 });
  });
});

describe('photoFileContentType', () => {
  it('accepts supported photos, including files the system left untyped', () => {
    expect(photoFileContentType({ name: 'a.png', type: 'image/png' })).toBe('image/png');
    expect(photoFileContentType({ name: 'a.JPG', type: '' })).toBe('image/jpeg');
  });

  it('rejects HEIC whether or not the system reports its type', () => {
    expect(photoFileContentType({ name: 'IMG_1.HEIC', type: 'image/heic' })).toBeNull();
    expect(photoFileContentType({ name: 'IMG_1.heif', type: 'image/heif' })).toBeNull();
    expect(photoFileContentType({ name: 'IMG_1.HEIC', type: '' })).toBeNull();
  });
});
