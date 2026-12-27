import { CATALOGUE_AR } from '@reeltor/db';
import { getObjectStream, headObject, publicDownload } from '@reeltor/storage-notify/storage';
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

  it('builds same-origin URLs, because the app ships the files', () => {
    const url = '/api/media/seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg';
    expect(demoCataloguePublicUrl('seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg')).toBe(url);
    expect(demoCatalogueCoverUrl('demo-palermo-soho-loft')).toBe(url);
  });

  it('percent-encodes path segments in public URLs', () => {
    expect(demoCataloguePublicUrl('seed/demo/ar/foo bar/photo 1.jpg')).toBe(
      '/api/media/seed/demo/ar/foo%20bar/photo%201.jpg',
    );
  });

  it('ships a readable file for every photo, video and avatar in the catalogue', async () => {
    const keys = CATALOGUE_AR.listings.flatMap((l) => [
      ...l.photos,
      ...Object.values(l.videosByLang ?? {}),
    ]);
    keys.push(CATALOGUE_AR.agent!.avatarR2Key!);
    for (const key of keys) {
      const meta = await headObject(key);
      expect(meta?.sizeBytes, key).toBeGreaterThan(1000);
      expect(await publicDownload(key)).toMatch(/\/api\/media\/seed\/demo\/ar\//);
    }
  });

  it('reads a byte range of a bundled video', async () => {
    const res = await getObjectStream('seed/demo/ar/demo-palermo-soho-loft/en.mp4', {
      start: 4,
      end: 7,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of res!.stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('ftyp');
    expect(res!.sizeBytes).toBe(4);
  });
});
