import { describe, expect, it } from 'vitest';
import { resolveTurnstileMode } from '@/lib/turnstile';

// In the open-source self-hosted build, Turnstile is strictly optional
// (CAPTCHA_PROVIDER defaults to "none" or self-hosted "altcha"). Both keys
// must be present to enable Turnstile; missing or partial keys degrade cleanly
// to "disabled" without boot-crashing the server.
describe('resolveTurnstileMode', () => {
  it('returns "disabled" when neither key is set (honeypot + rate-limit only)', () => {
    expect(resolveTurnstileMode(undefined, undefined)).toBe('disabled');
    expect(resolveTurnstileMode('', '')).toBe('disabled');
    expect(resolveTurnstileMode('   ', '   ')).toBe('disabled');
  });

  it('returns "enabled" when both keys are set', () => {
    expect(resolveTurnstileMode('0x_secret', '0x_sitekey')).toBe('enabled');
  });

  it('degrades cleanly to "disabled" when only the secret is set', () => {
    expect(resolveTurnstileMode('0x_secret', undefined)).toBe('disabled');
    expect(resolveTurnstileMode('0x_secret', '')).toBe('disabled');
  });

  it('degrades cleanly to "disabled" when only the site key is set', () => {
    expect(resolveTurnstileMode(undefined, '0x_sitekey')).toBe('disabled');
    expect(resolveTurnstileMode('', '0x_sitekey')).toBe('disabled');
  });
});
