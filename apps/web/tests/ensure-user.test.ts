import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.AUTH_SECRET ??= 'test-secret-at-least-32-characters-long';
process.env.REDIS_URL ??= 'redis://localhost:6379';

import { eq } from 'drizzle-orm';
import { db, users } from '@reeltor/db';

const DEV_USER_EMAIL = 'emily.chen@reeltor.local';

const authStub = vi.fn();
const getLocaleStub = vi.fn();
let refererValue: string | null = null;

vi.mock('@/auth', () => ({
  auth: () => authStub(),
}));

vi.mock('next-intl/server', () => ({
  getLocale: () => getLocaleStub(),
}));

vi.mock('next/headers', () => ({
  headers: async () => ({
    get: (name: string) =>
      name.toLowerCase() === 'referer' ? refererValue : null,
  }),
}));

describe('ensureUser DEV_BYPASS_AUTH gate', () => {
  const originalFlag = process.env.DEV_BYPASS_AUTH;
  const originalAppUrl = process.env.APP_URL;
  const originalAuthUrl = process.env.AUTH_URL;
  const originalNextAuthUrl = process.env.NEXTAUTH_URL;

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.DEV_BYPASS_AUTH;
    } else {
      process.env.DEV_BYPASS_AUTH = originalFlag;
    }
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
    if (originalAuthUrl === undefined) delete process.env.AUTH_URL;
    else process.env.AUTH_URL = originalAuthUrl;
    if (originalNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = originalNextAuthUrl;
    vi.resetModules();
    authStub.mockReset();
  });

  beforeEach(() => {
    vi.resetModules();
    refererValue = null;
    getLocaleStub.mockResolvedValue('en');
    // Local defaults so bypass import tests do not trip the S4 production-URL
    // guard when the shell happens to export a production APP_URL.
    process.env.APP_URL = 'http://localhost:3000';
    process.env.AUTH_URL = 'http://localhost:3000';
    delete process.env.NEXTAUTH_URL;
  });

  async function importFresh() {
    return import('../src/lib/ensure-user');
  }

  it('returns DEV_BYPASS user when DEV_BYPASS_AUTH is exactly "1"', async () => {
    process.env.DEV_BYPASS_AUTH = '1';
    const mod = await importFresh();
    expect(mod.DEV_BYPASS_ACTIVE).toBe(true);
    const user = await mod.ensureUser();
    expect(typeof user.id).toBe('string');
    expect(authStub).not.toHaveBeenCalled();
  });

  it('refuses to load when bypass is set and APP_URL is production-facing (S4)', async () => {
    process.env.DEV_BYPASS_AUTH = '1';
    // Guard keys off APP_URL host independent of NODE_ENV (NODE_ENV is
    // read-only under @types/node; production-URL alone is the S4 signal).
    process.env.APP_URL = 'https://example.com';
    await expect(importFresh()).rejects.toThrow(/DEV_BYPASS_AUTH=1 must NEVER/);
  });

  it('does NOT activate the bypass when DEV_BYPASS_AUTH is "true"', async () => {
    process.env.DEV_BYPASS_AUTH = 'true';
    const mod = await importFresh();
    expect(mod.DEV_BYPASS_ACTIVE).toBe(false);
  });

  it('does NOT activate the bypass when DEV_BYPASS_AUTH is "0"', async () => {
    process.env.DEV_BYPASS_AUTH = '0';
    const mod = await importFresh();
    expect(mod.DEV_BYPASS_ACTIVE).toBe(false);
  });

  it('throws unauthenticated when no session and bypass off', async () => {
    delete process.env.DEV_BYPASS_AUTH;
    const mod = await importFresh();
    authStub.mockResolvedValue(null);
    await expect(mod.ensureUser()).rejects.toThrow('unauthenticated');
    expect(authStub).toHaveBeenCalledTimes(1);
  });

  it('returns the user row matching the session user id', async () => {
    delete process.env.DEV_BYPASS_AUTH;
    const mod = await importFresh();

    const email = `${Math.random().toString(36).slice(2)}@ensure-user-test.local`;
    const [row] = await db.insert(users).values({ email }).returning();
    authStub.mockResolvedValue({ user: { id: row!.id, email } });

    const user = await mod.ensureUser();
    expect(user.id).toBe(row!.id);
    expect(user.email).toBe(email);

    await db.delete(users).where(eq(users.id, row!.id));
  });

  it('throws unauthenticated when the session id has no matching user row', async () => {
    delete process.env.DEV_BYPASS_AUTH;
    const mod = await importFresh();
    // A well-formed uuid that does not exist in the users table. The adapter
    // creates the row at sign-in, so a session id with no row is a data
    // inconsistency, not a first login — ensureUser must reject, not create.
    authStub.mockResolvedValue({
      user: { id: '00000000-0000-0000-0000-000000000000' },
    });
    await expect(mod.ensureUser()).rejects.toThrow('unauthenticated');
    expect(authStub).toHaveBeenCalledTimes(1);
  });

  it('dev-bypass picks persona from referer when API route lacks locale prefix', async () => {
    await db
      .insert(users)
      .values({ email: 'luana.ferreira@reeltor.local' })
      .onConflictDoNothing();
    process.env.DEV_BYPASS_AUTH = '1';
    refererValue =
      'http://localhost:3000/pt-BR/app/listings/7e88ba5f-7647-4527-ac80-77623812b037';
    getLocaleStub.mockResolvedValue('en');
    const mod = await importFresh();
    const user = await mod.ensureUser();
    expect(user.email).toBe('luana.ferreira@reeltor.local');
  });

  it('dev-bypass falls back to getLocale when referer is missing', async () => {
    await db
      .insert(users)
      .values({ email: 'mateo.iglesias@reeltor.local' })
      .onConflictDoNothing();
    process.env.DEV_BYPASS_AUTH = '1';
    refererValue = null;
    getLocaleStub.mockResolvedValue('es-AR');
    const mod = await importFresh();
    const user = await mod.ensureUser();
    expect(user.email).toBe('mateo.iglesias@reeltor.local');
  });
});

describe('syncUserLocale', () => {
  async function importFresh() {
    vi.resetModules();
    return import('../src/lib/ensure-user');
  }

  it('persists locale for a NULL-locale user (regression)', async () => {
    const mod = await importFresh();
    const email = `${Math.random().toString(36).slice(2)}@test.local`;
    const [row] = await db.insert(users).values({ email }).returning(); // locale NULL
    await mod.syncUserLocale(row!.id, 'en');
    const [after] = await db
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, row!.id));
    expect(after?.locale).toBe('en');
    await db.delete(users).where(eq(users.id, row!.id));
  });

  it('is a no-op when the locale already matches', async () => {
    const mod = await importFresh();
    const email = `${Math.random().toString(36).slice(2)}@test.local`;
    const [row] = await db
      .insert(users)
      .values({ email, locale: 'en' })
      .returning();
    await mod.syncUserLocale(row!.id, 'en');
    const [after] = await db
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, row!.id));
    expect(after?.locale).toBe('en');
    await db.delete(users).where(eq(users.id, row!.id));
  });
});
