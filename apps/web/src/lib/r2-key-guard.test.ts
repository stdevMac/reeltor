import { describe, expect, it } from 'vitest';
import { assertOwnUploadKey, isOwnUploadKey } from './r2-key-guard';

const ME = 'user-aaa';
const OTHER = 'user-bbb';

describe('isOwnUploadKey', () => {
  it('accepts a well-formed key in the caller namespace', () => {
    expect(isOwnUploadKey(ME, `uploads/${ME}/abcd-1234-photo.jpg`)).toBe(true);
  });

  it('rejects a key in another tenant namespace (IDOR)', () => {
    expect(isOwnUploadKey(ME, `uploads/${OTHER}/abcd-1234-photo.jpg`)).toBe(false);
  });

  it('rejects a key with NO uploads/<id>/ prefix', () => {
    expect(isOwnUploadKey(ME, `voice-samples/${ME}/x.m4a`)).toBe(false);
    expect(isOwnUploadKey(ME, `users/${ME}/listings/x.jpg`)).toBe(false);
  });

  it('rejects a path-traversal escape even with the right prefix', () => {
    expect(isOwnUploadKey(ME, `uploads/${ME}/../../videos/x.mp4`)).toBe(false);
    expect(isOwnUploadKey(ME, `uploads/${ME}/..`)).toBe(false);
  });

  it('rejects nested sub-segments (must be a single trailing segment)', () => {
    expect(isOwnUploadKey(ME, `uploads/${ME}/sub/dir/x.jpg`)).toBe(false);
  });

  it('rejects an empty trailing segment', () => {
    expect(isOwnUploadKey(ME, `uploads/${ME}/`)).toBe(false);
  });

  it('rejects a filename with characters outside the minted charset', () => {
    // The presigner sanitizes filenames to [A-Za-z0-9._-]; slashes and other
    // chars cannot appear in a legitimately-minted key.
    expect(isOwnUploadKey(ME, `uploads/${ME}/x y.jpg`)).toBe(false);
    expect(isOwnUploadKey(ME, `uploads/${ME}/x%2e%2e.jpg`)).toBe(false);
  });

  it('rejects when userId is empty (no namespace to enforce)', () => {
    expect(isOwnUploadKey('', 'uploads//x.jpg')).toBe(false);
  });
});

describe('assertOwnUploadKey', () => {
  it('returns void for a valid in-namespace key', () => {
    expect(() => assertOwnUploadKey(ME, `uploads/${ME}/abcd-photo.jpg`)).not.toThrow();
  });

  it('throws InvalidKeyError for a foreign-namespace key', () => {
    expect(() => assertOwnUploadKey(ME, `uploads/${OTHER}/x.jpg`)).toThrow();
  });
});
