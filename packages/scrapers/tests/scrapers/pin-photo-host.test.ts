import { describe, it, expect } from 'vitest';
import { pinPhotoHosts, PHOTO_CDN_DOMAINS } from '../../src/scrapers/pin-photo-host';

describe('pinPhotoHosts', () => {
  it('keeps URLs on the allowed domain and its subdomains', () => {
    expect(
      pinPhotoHosts(
        [
          'https://images.argenprop.com/a.jpg',
          'https://argenprop.com/b.jpg',
          'https://cdn.argenprop.com/c.jpg',
        ],
        PHOTO_CDN_DOMAINS.argenprop,
      ),
    ).toEqual([
      'https://images.argenprop.com/a.jpg',
      'https://argenprop.com/b.jpg',
      'https://cdn.argenprop.com/c.jpg',
    ]);
  });

  it('drops URLs on a foreign host', () => {
    expect(
      pinPhotoHosts(
        [
          'https://images.argenprop.com/a.jpg',
          'https://evil.example.com/x.jpg',
          'http://169.254.169.254/latest/meta-data/',
        ],
        PHOTO_CDN_DOMAINS.argenprop,
      ),
    ).toEqual(['https://images.argenprop.com/a.jpg']);
  });

  it('does not let a look-alike domain through (suffix-attached)', () => {
    expect(
      pinPhotoHosts(
        ['https://argenprop.com.evil.com/a.jpg', 'https://notargenprop.com/b.jpg'],
        PHOTO_CDN_DOMAINS.argenprop,
      ),
    ).toEqual([]);
  });

  it('drops non-http(s) and unparseable URLs', () => {
    expect(
      pinPhotoHosts(
        ['file:///etc/passwd', 'data:image/png;base64,xxx', 'not a url'],
        PHOTO_CDN_DOMAINS.dubizzle,
      ),
    ).toEqual([]);
  });

  it('pins the dubizzle family (subdomains)', () => {
    expect(
      pinPhotoHosts(
        [
          'https://images.dubizzle.com/x.jpg',
          'https://cdn.dubizzle.com/y.jpg',
          'https://evil.com/y.jpg',
        ],
        PHOTO_CDN_DOMAINS.dubizzle,
      ),
    ).toEqual([
      'https://images.dubizzle.com/x.jpg',
      'https://cdn.dubizzle.com/y.jpg',
    ]);
  });
});
