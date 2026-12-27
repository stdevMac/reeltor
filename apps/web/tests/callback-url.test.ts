import { describe, expect, it } from 'vitest';
import { sanitizeCallbackUrl } from '@/lib/callback-url';

describe('sanitizeCallbackUrl', () => {
  it('accepts a same-origin relative path with query', () => {
    expect(sanitizeCallbackUrl('/en/app/listings?tab=video')).toBe(
      '/en/app/listings?tab=video',
    );
  });
  it('accepts a bare locale-less app path (middleware localizes it later)', () => {
    expect(sanitizeCallbackUrl('/app/whatsapp')).toBe('/app/whatsapp');
  });
  it('rejects protocol-relative URLs (open redirect)', () => {
    expect(sanitizeCallbackUrl('//evil.test/phish')).toBeNull();
  });
  it('rejects dot segments that normalise to a protocol-relative path', () => {
    for (const raw of [
      '/..//evil.test/phish',
      '/.//evil.test/phish',
      '/en/../..//evil.test',
      '/%2e%2e//evil.test',
    ]) {
      expect(sanitizeCallbackUrl(raw)).toBeNull();
    }
  });
  it('rejects absolute URLs', () => {
    expect(sanitizeCallbackUrl('https://evil.test/phish')).toBeNull();
  });
  it('rejects values not starting with a single slash', () => {
    expect(sanitizeCallbackUrl('app/listings')).toBeNull();
    expect(sanitizeCallbackUrl('javascript:alert(1)')).toBeNull();
  });
  it('rejects backslash and control-character smuggling', () => {
    expect(sanitizeCallbackUrl('/\\evil.test')).toBeNull();
    expect(sanitizeCallbackUrl('/en/app\n.evil')).toBeNull();
  });
  it('rejects null, empty, and oversized values', () => {
    expect(sanitizeCallbackUrl(null)).toBeNull();
    expect(sanitizeCallbackUrl(undefined)).toBeNull();
    expect(sanitizeCallbackUrl('')).toBeNull();
    expect(sanitizeCallbackUrl('/' + 'a'.repeat(2001))).toBeNull();
  });
});
