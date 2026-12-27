import { describe, expect, it } from 'vitest';
import { authErrorType } from './auth-error-type';

describe('authErrorType', () => {
  it('reads the type of an Auth.js error', () => {
    expect(authErrorType(Object.assign(new Error('no'), { type: 'AccessDenied' }))).toBe(
      'AccessDenied',
    );
  });

  it('ignores Next.js redirects and unrelated errors, which must be rethrown', () => {
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;x' });
    expect(authErrorType(redirect)).toBeNull();
    expect(authErrorType(new Error('boom'))).toBeNull();
    expect(authErrorType('boom')).toBeNull();
  });
});
