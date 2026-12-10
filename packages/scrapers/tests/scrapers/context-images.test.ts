import { describe, it, expect, vi } from 'vitest';
import {
  buildContextImagesUrl,
  selectHostedListingImages,
  fetchHostedListingImages,
  type ContextManifestImage,
} from '../../src/scrapers/context-images';

describe('buildContextImagesUrl', () => {
  it('targets the scrape/images endpoint with hostedUrl + classification', () => {
    const url = new URL(buildContextImagesUrl('https://www.argenprop.com/x-123'));
    expect(url.origin + url.pathname).toBe(
      'https://api.context.dev/v1/web/scrape/images',
    );
    expect(url.searchParams.get('url')).toBe('https://www.argenprop.com/x-123');
    expect(url.searchParams.get('enrichment[hostedUrl]')).toBe('true');
    expect(url.searchParams.get('enrichment[classification]')).toBe('true');
  });
});

describe('selectHostedListingImages', () => {
  const ARGENPROP = ['argenprop.com'] as const;

  function img(over: Partial<ContextManifestImage>): ContextManifestImage {
    return { src: 'https://www.argenprop.com/static-content/1.jpg', type: 'url', ...over };
  }

  it('keeps host-pinned url images that context.dev hosted, returning the CDN url', () => {
    const out = selectHostedListingImages(
      [
        img({
          src: 'https://www.argenprop.com/static-content/1.jpg',
          enrichment: { url: 'https://cdn.context.dev/a.jpg', mimetype: 'image/jpeg', type: 'photography' },
        }),
      ],
      ARGENPROP,
    );
    expect(out).toEqual([
      {
        src: 'https://www.argenprop.com/static-content/1.jpg',
        hostedUrl: 'https://cdn.context.dev/a.jpg',
        mimetype: 'image/jpeg',
      },
    ]);
  });

  it('drops images context.dev could not host (no enrichment.url)', () => {
    const out = selectHostedListingImages(
      [img({ enrichment: { mimetype: 'image/jpeg' } })],
      ARGENPROP,
    );
    expect(out).toEqual([]);
  });

  it('drops images whose ORIGINAL host is not in the source CDN family', () => {
    const out = selectHostedListingImages(
      [
        img({
          src: 'https://tracker.evil.com/pixel.gif',
          enrichment: { url: 'https://cdn.context.dev/evil.jpg' },
        }),
      ],
      ARGENPROP,
    );
    expect(out).toEqual([]);
  });

  it('drops logos/icons/wordmarks even when hosted + on the right host', () => {
    const out = selectHostedListingImages(
      [
        img({
          src: 'https://www.argenprop.com/static-content/logo.png',
          enrichment: { url: 'https://cdn.context.dev/logo.png', type: 'logo' },
        }),
        img({
          src: 'https://www.argenprop.com/static-content/icon.svg',
          enrichment: { url: 'https://cdn.context.dev/icon.png', type: 'icon' },
        }),
      ],
      ARGENPROP,
    );
    expect(out).toEqual([]);
  });

  it('requires the source photo-path token when given (drops same-host chrome)', () => {
    // Reproduces the real Argenprop manifest shape: 1 real /static-content/
    // photo + a same-host banner context.dev misclassified as "photography".
    const out = selectHostedListingImages(
      [
        img({
          src: 'https://www.argenprop.com/static-content/77/abc_u_small.jpg',
          enrichment: { url: 'https://cdn.context.dev/photo.jpg', type: 'photography' },
        }),
        img({
          src: 'https://www.argenprop.com/content/images/menu-header.jpg',
          enrichment: { url: 'https://cdn.context.dev/banner.jpg', type: 'photography' },
        }),
      ],
      ARGENPROP,
      ['/static-content/'],
    );
    expect(out.map((i) => i.hostedUrl)).toEqual(['https://cdn.context.dev/photo.jpg']);
  });

  it('ignores inline svg / data-uri entries (non-url types)', () => {
    const out = selectHostedListingImages(
      [img({ type: 'html', src: '<svg/>', enrichment: { url: 'https://cdn.context.dev/x' } })],
      ARGENPROP,
    );
    expect(out).toEqual([]);
  });

  it('de-dupes repeated hosted urls, preserving first-seen order', () => {
    const out = selectHostedListingImages(
      [
        img({ src: 'https://www.argenprop.com/static-content/1.jpg', enrichment: { url: 'https://cdn.context.dev/a.jpg' } }),
        img({ src: 'https://www.argenprop.com/static-content/1-dup.jpg', enrichment: { url: 'https://cdn.context.dev/a.jpg' } }),
        img({ src: 'https://www.argenprop.com/static-content/2.jpg', enrichment: { url: 'https://cdn.context.dev/b.jpg' } }),
      ],
      ARGENPROP,
    );
    expect(out.map((i) => i.hostedUrl)).toEqual([
      'https://cdn.context.dev/a.jpg',
      'https://cdn.context.dev/b.jpg',
    ]);
  });
});

describe('fetchHostedListingImages', () => {
  it('sends the bearer key and returns the host-pinned hosted photos', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          images: [
            {
              src: 'https://www.argenprop.com/static-content/1.jpg',
              type: 'url',
              enrichment: { url: 'https://cdn.context.dev/a.jpg', mimetype: 'image/jpeg', type: 'photography' },
            },
            // page chrome — must be filtered out
            { src: 'https://www.argenprop.com/Content/images/logo.webp', type: 'url', enrichment: { url: 'https://cdn.context.dev/logo.png', type: 'logo' } },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const out = await fetchHostedListingImages('https://www.argenprop.com/x-123', {
      apiKey: 'ctx_test_key',
      allowedDomains: ['argenprop.com'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(out).toEqual([
      {
        src: 'https://www.argenprop.com/static-content/1.jpg',
        hostedUrl: 'https://cdn.context.dev/a.jpg',
        mimetype: 'image/jpeg',
      },
    ]);
    const [, init] = fetchImpl.mock.calls[0]!;
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer ctx_test_key',
    });
  });

  it('throws on a non-2xx so the caller can log + fall back', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('nope', { status: 402 }));
    await expect(
      fetchHostedListingImages('https://www.argenprop.com/x', {
        apiKey: 'k',
        allowedDomains: ['argenprop.com'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/HTTP 402/);
  });

  it('throws when the response shape is unexpected', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: false }), { status: 200 }),
    );
    await expect(
      fetchHostedListingImages('https://www.argenprop.com/x', {
        apiKey: 'k',
        allowedDomains: ['argenprop.com'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/malformed/);
  });
});
