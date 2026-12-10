import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import authConfig from './auth.config';

describe('auth.config security invariants', () => {
  it('never enables allowDangerousEmailAccountLinking in auth.config.ts or auth.ts', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const configSrc = readFileSync(resolve(here, './auth.config.ts'), 'utf8');
    const authSrc = readFileSync(resolve(here, './auth.ts'), 'utf8');
    expect(configSrc).not.toMatch(/allowDangerousEmailAccountLinking\s*:\s*true/);
    expect(authSrc).not.toMatch(/allowDangerousEmailAccountLinking\s*:\s*true/);
  });

  it('propagates id, role, and sessionVersion onto the session', () => {
    const session = authConfig.callbacks.session({
      session: { user: { id: '', email: 'a@b.com' }, expires: '' } as never,
      token: { sub: 'user-123', role: 'admin', sessionVersion: 4 } as never,
    } as never);
    expect(session.user.id).toBe('user-123');
    expect(session.user.role).toBe('admin');
    expect(session.user.sessionVersion).toBe(4);
  });
});

describe('auth.config pages (Task 17)', () => {
  it('routes verify-request to the branded check-email page', () => {
    expect(authConfig.pages?.verifyRequest).toBe('/sign-in/check-email');
  });

  it('keeps signIn at the bare locale-unaware /sign-in path', () => {
    expect(authConfig.pages?.signIn).toBe('/sign-in');
  });

  it('routes Auth.js error pages (expired magic link) to branded /sign-in', () => {
    expect(authConfig.pages?.error).toBe('/sign-in');
  });
});
