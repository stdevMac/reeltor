import { describe, expect, it } from 'vitest';
import { videoRetryHref, videosEmptyCtaHref } from './empty-cta';

describe('videosEmptyCtaHref', () => {
  it('opens the most recent listing on the video tab', () => {
    expect(videosEmptyCtaHref('es-AR', 'listing-123')).toBe(
      '/es-AR/app/listings/listing-123?tab=video',
    );
  });

  it('sends a listing-less agent to create a listing', () => {
    expect(videosEmptyCtaHref('en', null)).toBe('/en/app/listings/new');
  });
});

describe('videoRetryHref', () => {
  it('retries from the listing video tab when a listing exists', () => {
    expect(videoRetryHref('en', 'listing-9')).toBe(
      '/en/app/listings/listing-9?tab=video',
    );
  });

  it('falls back to the listings index when the video has no listing', () => {
    expect(videoRetryHref('pt-BR', null)).toBe('/pt-BR/app/listings');
  });
});
