import { describe, expect, it } from 'vitest';
import {
  demoCatalogueCoverUrl,
  demoCataloguePhotos,
  demoCataloguePublicUrl,
  demoCatalogueVideo,
} from './demo-catalogue-media';

describe('demo-catalogue-media', () => {
  it('resolves catalogue photos for a known demo listing slug', () => {
    const photos = demoCataloguePhotos('demo-palermo-soho-loft');
    expect(photos.length).toBeGreaterThanOrEqual(3);
    expect(photos[0]?.r2Key).toBe(
      'seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
    );
    expect(photos[0]?.id).toContain('demo-palermo-soho-loft');
  });

  it('returns empty photos for unknown slugs (no invented media)', () => {
    expect(demoCataloguePhotos('not-a-real-demo-slug')).toEqual([]);
    expect(demoCatalogueCoverUrl('not-a-real-demo-slug')).toBeNull();
    expect(demoCatalogueVideo('not-a-real-demo-slug', 'en')).toBeNull();
  });

  it('prefers the buyer chat locale video then falls back to es', () => {
    const en = demoCatalogueVideo('demo-recoleta-clasico', 'en');
    expect(en?.language).toBe('en');
    expect(en?.r2Key).toBe('seed/demo/ar/demo-recoleta-clasico/en.mp4');

    const es = demoCatalogueVideo('demo-recoleta-clasico', 'es');
    expect(es?.r2Key).toBe('seed/demo/ar/demo-recoleta-clasico/es.mp4');
  });

  it('builds non-expiring public CDN URLs without private credentials', () => {
    const url = demoCataloguePublicUrl(
      'seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
      'https://cdn.example.com',
    );
    expect(url).toBe(
      'https://cdn.example.com/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
    );
    expect(demoCatalogueCoverUrl('demo-palermo-soho-loft', undefined, 'https://cdn.example.com')).toBe(
      'https://cdn.example.com/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
    );
  });

  it('percent-encodes path segments in public URLs', () => {
    const url = demoCataloguePublicUrl('seed/demo/ar/foo bar/photo 1.jpg', 'https://cdn.example');
    expect(url).toBe('https://cdn.example/seed/demo/ar/foo%20bar/photo%201.jpg');
  });
});
