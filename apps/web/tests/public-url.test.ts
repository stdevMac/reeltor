import { describe, it, expect } from 'vitest';
import { referralUrlAbsolute } from '@/lib/public-url';

describe('referralUrlAbsolute', () => {
  it('builds a ?ref= link on the app origin', () => {
    const url = referralUrlAbsolute('RLT7K2M');
    expect(url).toMatch(/\/\?ref=RLT7K2M$/);
  });
});
