import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('@reeltor/listings', () => ({
  DEMO_AGENT_SLUG: 'reeltor-demo',
  listDemoListings: vi.fn(async () => [
    { id: 'wrong-listing', slug: 'demo-recoleta-clasico' },
    { id: 'canonical-listing', slug: 'demo-palermo-soho-loft' },
  ]),
  getReadyVideoForListingInLanguage: vi.fn(async () => ({
    masterR2Key: 'seed/demo/ar/demo-palermo-soho-loft/es.mp4',
    streamableUrl: null,
  })),
}));

import { loadSampleVideoUrl } from '@/lib/sample-video';
import {
  CANONICAL_SAMPLE_PHOTO_KEYS,
  CANONICAL_SAMPLE_LOCALE_MAP,
  CANONICAL_SAMPLE_SLUG,
  CANONICAL_SAMPLE_VIDEO_KEYS,
  canonicalSampleLocale,
  canonicalSamplePublicUrl,
} from '@/lib/canonical-sample-media';

const originalS3Base = process.env.S3_PUBLIC_BASE_URL;
const originalR2Base = process.env.R2_PUBLIC_BASE_URL;

beforeEach(() => {
  delete process.env.S3_PUBLIC_BASE_URL;
  delete process.env.R2_PUBLIC_BASE_URL;
});

afterEach(() => {
  vi.clearAllMocks();
  if (originalS3Base === undefined) delete process.env.S3_PUBLIC_BASE_URL;
  else process.env.S3_PUBLIC_BASE_URL = originalS3Base;
  if (originalR2Base === undefined) delete process.env.R2_PUBLIC_BASE_URL;
  else process.env.R2_PUBLIC_BASE_URL = originalR2Base;
});

describe('canonical sample media', () => {
  it('defines the exact Palermo slug and five ordered photos', () => {
    expect(CANONICAL_SAMPLE_SLUG).toBe('demo-palermo-soho-loft');
    expect(CANONICAL_SAMPLE_PHOTO_KEYS).toEqual([
      'seed/demo/ar/demo-palermo-soho-loft/photo-1.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-2.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-3.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-4.jpg',
      'seed/demo/ar/demo-palermo-soho-loft/photo-5.jpg',
    ]);
  });

  it('exports the supported web-locale mapping', () => {
    expect(CANONICAL_SAMPLE_LOCALE_MAP).toEqual({
      'es-AR': 'es',
      en: 'en',
      'pt-BR': 'pt',
    });
  });

  it.each([
    ['es-AR', 'es', CANONICAL_SAMPLE_VIDEO_KEYS.es],
    ['en', 'en', CANONICAL_SAMPLE_VIDEO_KEYS.en],
    ['pt-BR', 'pt', CANONICAL_SAMPLE_VIDEO_KEYS.pt],
    ['fr', 'en', CANONICAL_SAMPLE_VIDEO_KEYS.en],
  ] as const)('maps %s to the %s canonical video', (locale, language, key) => {
    expect(canonicalSampleLocale(locale)).toBe(language);
    expect(canonicalSamplePublicUrl(key, 'https://media.example.test/')).toBe(`https://media.example.test/${key}`);
  });

  it('uses the same-origin /api/media proxy when no public object-storage base is configured', () => {
    expect(canonicalSamplePublicUrl(CANONICAL_SAMPLE_VIDEO_KEYS.en, '')).toBe(
      '/api/media/seed/demo/ar/demo-palermo-soho-loft/en.mp4',
    );
  });
});

describe('loadSampleVideoUrl', () => {
  it('selects the exact canonical listing and uses its ready streamable URL', async () => {
    const mod = await import('@reeltor/listings');
    vi.mocked(mod.getReadyVideoForListingInLanguage).mockResolvedValueOnce({
      masterR2Key: 'ignored.mp4',
      streamableUrl: 'https://streamable.com/canonical',
    } as never);

    const url = await loadSampleVideoUrl('es-AR');

    expect(mod.getReadyVideoForListingInLanguage).toHaveBeenCalledWith('canonical-listing', 'es');
    expect(url).toBe('https://streamable.com/canonical');
  });

  it('uses the same-origin localized canonical video when the canonical listing is absent', async () => {
    const mod = await import('@reeltor/listings');
    vi.mocked(mod.listDemoListings).mockResolvedValueOnce([]);
    expect(await loadSampleVideoUrl('pt-BR')).toBe('/api/media/seed/demo/ar/demo-palermo-soho-loft/pt.mp4');
  });

  it('uses the same-origin canonical video when database/media lookup fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const mod = await import('@reeltor/listings');
      vi.mocked(mod.listDemoListings).mockRejectedValueOnce(new Error('database unavailable'));
      expect(await loadSampleVideoUrl('en')).toBe('/api/media/seed/demo/ar/demo-palermo-soho-loft/en.mp4');
    } finally {
      warning.mockRestore();
    }
  });

  it('uses the same-origin canonical video when ready-media lookup fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const mod = await import('@reeltor/listings');
      vi.mocked(mod.getReadyVideoForListingInLanguage).mockRejectedValueOnce(new Error('private storage unavailable'));
      expect(await loadSampleVideoUrl('es-AR')).toBe(
        '/api/media/seed/demo/ar/demo-palermo-soho-loft/es.mp4',
      );
    } finally {
      warning.mockRestore();
    }
  });
});
