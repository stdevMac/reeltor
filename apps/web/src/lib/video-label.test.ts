import { describe, expect, it } from 'vitest';
import type { Listing } from '@reeltor/db';
import { videoLabel, videoShareAddress } from './video-label';

const listing = {
  title: 'Arce 950',
  slug: 'arce-950',
  addressFull: 'Arce 950, CABA',
  addressPublicPart: 'Arce al 900',
  neighborhood: 'Palermo',
  propertyType: 'apartment',
  fieldVisibility: { addressPublicPart: 'private' },
} as unknown as Listing;

describe('videoShareAddress', () => {
  it('says what the listing shows now, not what the video froze', () => {
    const shared = videoShareAddress('Arce al 900', listing, 'es-AR');
    expect(shared).toContain('Palermo');
    expect(shared).not.toContain('Arce');
  });

  it('uses the text of the video when its listing is gone', () => {
    expect(videoShareAddress(' Palermo ', null, 'en')).toBe('Palermo');
    expect(videoShareAddress(null, null, 'en')).toBe('');
  });
});

describe('videoLabel', () => {
  it('tells the agent which listing it is, also without a title', () => {
    const untitled = { ...listing, title: null, addressPublicPart: null } as Listing;
    expect(videoLabel('Property', untitled)).toBe('Arce 950, CABA');
    expect(videoLabel(' Palermo ', null)).toBe('Palermo');
  });
});
