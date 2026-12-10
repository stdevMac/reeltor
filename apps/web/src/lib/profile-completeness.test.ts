import { describe, expect, it } from 'vitest';
import { PUBLIC_PROFILE_FIELDS, publicProfileGaps } from './profile-completeness';

describe('publicProfileGaps', () => {
  it('exports the canonical ordered field list used for completion math', () => {
    expect(PUBLIC_PROFILE_FIELDS).toEqual(['avatar', 'specialty', 'city', 'bio']);
  });
  it('reports all four buyer-facing fields when the profile is bare', () => {
    expect(publicProfileGaps({})).toEqual(['avatar', 'specialty', 'city', 'bio']);
  });

  it('returns [] when every public field is filled', () => {
    expect(
      publicProfileGaps({
        avatarR2Key: 'agents/123/avatar.jpg',
        specialty: 'Luxury Puerto Madero',
        city: 'Buenos Aires',
        bio: 'Ten years closing waterfront apartments.',
      }),
    ).toEqual([]);
  });

  it('treats whitespace-only strings as empty', () => {
    expect(
      publicProfileGaps({
        avatarR2Key: 'k',
        specialty: '   ',
        city: '\n',
        bio: 'real bio',
      }),
    ).toEqual(['specialty', 'city']);
  });

  it('counts a missing avatar (null/undefined key) as a gap', () => {
    expect(
      publicProfileGaps({
        avatarR2Key: null,
        specialty: 'x',
        city: 'y',
        bio: 'z',
      }),
    ).toEqual(['avatar']);
  });

  it('preserves display order (avatar, specialty, city, bio)', () => {
    expect(
      publicProfileGaps({ specialty: 'x', city: '' }),
    ).toEqual(['avatar', 'city', 'bio']);
  });
});
