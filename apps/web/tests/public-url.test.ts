import { afterEach, describe, it, expect, vi } from 'vitest';
import { env } from '@/env';
import { publicOrigin, referralUrlAbsolute } from '@/lib/public-url';

describe('publicOrigin', () => {
  const original = env.APP_URL;
  afterEach(() => {
    env.APP_URL = original;
    vi.unstubAllEnvs();
  });

  it('keeps the scheme of APP_URL, so plain-http installs get working links', () => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_HOST', '');
    env.APP_URL = 'http://192.168.1.20:3000';
    expect(publicOrigin()).toBe('http://192.168.1.20:3000');
    env.APP_URL = 'https://homes.example.com';
    expect(publicOrigin()).toBe('https://homes.example.com');
  });
});


describe('referralUrlAbsolute', () => {
  it('builds a ?ref= link on the app origin', () => {
    const url = referralUrlAbsolute('RLT7K2M');
    expect(url).toMatch(/\/\?ref=RLT7K2M$/);
  });
});
