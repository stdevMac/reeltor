import { describe, expect, it } from 'vitest';
import {
  assetProxyUrl,
  listingPhotoProxyUrl,
  marketingPageHref,
  marketingShareText,
} from './share';

describe('marketing share helpers', () => {
  it('combines caption and hashtags with one blank line', () => {
    expect(marketingShareText('Hello', ['#a', '#b'])).toBe('Hello\n\n#a #b');
  });

  it('omits the hashtag block when empty', () => {
    expect(marketingShareText('Hello', [])).toBe('Hello');
  });

  it('builds a guarded asset URL', () => {
    expect(assetProxyUrl('users/u/marketing/p/1x1.png')).toBe(
      '/api/marketing/asset?key=users%2Fu%2Fmarketing%2Fp%2F1x1.png',
    );
  });

  it('builds a listing-photo preview URL by id', () => {
    expect(listingPhotoProxyUrl('photo 1')).toBe(
      '/api/marketing/photo?photoId=photo%201',
    );
  });

  it('builds locale-prefixed marketing routes', () => {
    expect(marketingPageHref('en')).toBe('/en/app/marketing');
    expect(
      marketingPageHref('pt-BR', {
        listingId: '11111111-1111-4111-8111-111111111111',
        template: 'just_listed',
      }),
    ).toBe(
      '/pt-BR/app/marketing?listing=11111111-1111-4111-8111-111111111111&template=just_listed',
    );
  });
});
