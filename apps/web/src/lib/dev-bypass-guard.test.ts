import { describe, expect, it } from 'vitest';
import {
  assertDevBypassSafe,
  isProductionFacingUrl,
} from './dev-bypass-guard';

describe('isProductionFacingUrl', () => {
  it('treats localhost variants as non-production', () => {
    expect(isProductionFacingUrl('http://localhost:3000')).toBe(false);
    expect(isProductionFacingUrl('http://127.0.0.1:3000')).toBe(false);
    expect(isProductionFacingUrl('http://app.localhost:3000')).toBe(false);
  });

  it('treats public hosts as production-facing', () => {
    expect(isProductionFacingUrl('https://example.com')).toBe(true);
    expect(isProductionFacingUrl('https://app.example.com')).toBe(true);
  });

  it('ignores empty/invalid values', () => {
    expect(isProductionFacingUrl(undefined)).toBe(false);
    expect(isProductionFacingUrl('')).toBe(false);
    expect(isProductionFacingUrl('not-a-url')).toBe(false);
  });
});

describe('assertDevBypassSafe (S4)', () => {
  it('allows bypass with local APP_URL when NODE_ENV is not production', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'development',
        APP_URL: 'http://localhost:3000',
        AUTH_URL: 'http://localhost:3000',
      }),
    ).not.toThrow();
  });

  it('throws when NODE_ENV is production even with local URLs', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'production',
        APP_URL: 'http://localhost:3000',
      }),
    ).toThrow(/DEV_BYPASS_AUTH=1 must NEVER/);
  });

  it('throws when APP_URL is production-facing even if NODE_ENV is unset', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        // NODE_ENV deliberately omitted (container leak scenario)
        APP_URL: 'https://example.com',
      }),
    ).toThrow(/APP_URL\/AUTH_URL/);
  });

  it('throws when AUTH_URL is production-facing with NODE_ENV=development', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'development',
        APP_URL: 'http://localhost:3000',
        AUTH_URL: 'https://example.com',
      }),
    ).toThrow(/APP_URL\/AUTH_URL/);
  });

  it('throws when bypass is requested with no proof of non-production', () => {
    // Container image ships DEV_BYPASS_AUTH=1 with a bare env (NODE_ENV and all
    // URL envs unset). Old blocklist logic let this through; positive-proof
    // logic must refuse it.
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        // NODE_ENV, APP_URL, AUTH_URL, NEXTAUTH_URL all deliberately omitted
      }),
    ).toThrow(/NODE_ENV=development|localhost/);
  });

  it('allows bypass with NODE_ENV=development and no URL envs', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'development',
        // no URL envs
      }),
    ).not.toThrow();
  });

  it('allows bypass with NODE_ENV=test and no URL envs', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'test',
      }),
    ).not.toThrow();
  });

  it('allows bypass with NODE_ENV unset but a localhost AUTH_URL', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        // NODE_ENV omitted
        AUTH_URL: 'http://localhost:3000',
      }),
    ).not.toThrow();
  });

  it('is a no-op when bypass is off', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '0',
        NODE_ENV: 'production',
        APP_URL: 'https://example.com',
      }),
    ).not.toThrow();
  });

  it('skips during NEXT_PHASE build', () => {
    expect(() =>
      assertDevBypassSafe({
        DEV_BYPASS_AUTH: '1',
        NODE_ENV: 'production',
        NEXT_PHASE: 'phase-production-build',
        APP_URL: 'https://example.com',
      }),
    ).not.toThrow();
  });
});
