import { describe, it, expect } from 'vitest';
import { resolveDemoAvatarUrl } from '@/lib/public-page-loaders';

describe('resolveDemoAvatarUrl — demo agent reuses the brand logo, /u unchanged', () => {
  const host = 'example.com';

  it('falls back to the static brand mark for the demo when no avatar is uploaded', () => {
    expect(resolveDemoAvatarUrl(null, true, host)).toBe(
      'https://example.com/brand/reeltor-mark.svg',
    );
  });

  it('keeps null on real /u pages (→ initials placeholder), never the logo', () => {
    expect(resolveDemoAvatarUrl(null, false, host)).toBeNull();
  });

  it('never overrides a real uploaded avatar, demo or not', () => {
    const uploaded = 'https://cdn.example.com/agents/jane/avatar.jpg';
    expect(resolveDemoAvatarUrl(uploaded, true, host)).toBe(uploaded);
    expect(resolveDemoAvatarUrl(uploaded, false, host)).toBe(uploaded);
  });
});
