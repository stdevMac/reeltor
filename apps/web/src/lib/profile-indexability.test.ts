import { describe, expect, it } from 'vitest';
import { isIndexableAgentProfile } from './profile-indexability';

describe('isIndexableAgentProfile', () => {
  it('requires displayName + contact + at least one public listing', () => {
    expect(
      isIndexableAgentProfile({
        displayName: 'Ana',
        contactEnabled: true,
        publicListingCount: 1,
      }),
    ).toBe(true);
  });

  it('rejects missing display name', () => {
    expect(
      isIndexableAgentProfile({
        displayName: null,
        contactEnabled: true,
        publicListingCount: 2,
      }),
    ).toBe(false);
    expect(
      isIndexableAgentProfile({
        displayName: '   ',
        contactEnabled: true,
        publicListingCount: 2,
      }),
    ).toBe(false);
  });

  it('rejects no contact path', () => {
    expect(
      isIndexableAgentProfile({
        displayName: 'Ana',
        contactEnabled: false,
        publicListingCount: 3,
      }),
    ).toBe(false);
  });

  it('rejects zero public listings', () => {
    expect(
      isIndexableAgentProfile({
        displayName: 'Ana',
        contactEnabled: true,
        publicListingCount: 0,
      }),
    ).toBe(false);
  });
});
