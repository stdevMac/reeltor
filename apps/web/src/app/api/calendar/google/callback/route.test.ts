import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';

const {
  ensureUserMock,
  insertMock,
  selectMock,
  exchangeMock,
  encryptMock,
} = vi.hoisted(() => ({
  ensureUserMock: vi.fn(),
  insertMock: vi.fn(),
  selectMock: vi.fn(),
  exchangeMock: vi.fn(),
  encryptMock: vi.fn((v: string) => `enc:${v}`),
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: (...a: unknown[]) => ensureUserMock(...a),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: async () => ({ user: await ensureUserMock() }),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));
vi.mock('@/env', () => ({
  env: {
    APP_URL: 'https://app.example',
    AUTH_SECRET: 'secret',
    GOOGLE_CALENDAR_CLIENT_ID: 'cid',
    GOOGLE_CALENDAR_CLIENT_SECRET: 'csec',
  },
}));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return {
    ...actual,
    db: {
      insert: insertMock,
      select: selectMock,
    },
    encryptSecret: encryptMock,
  };
});
vi.mock('@reeltor/scheduling/calendar', () => ({
  googleCalendarProvider: {
    id: 'google',
    scopes: ['s1'],
    exchangeCode: (...a: unknown[]) => exchangeMock(...a),
  },
}));

import { GET } from './route';

function stateFor(userId: string) {
  const nonce = 'n'.repeat(32);
  const payload = `${userId}.${nonce}`;
  const sig = createHmac('sha256', 'secret').update(payload).digest('hex');
  return `${payload}.${sig}`;
}

describe('GET /api/calendar/google/callback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WA_AUTH_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef';
    selectMock.mockReturnValue({
      from: () => ({
        where: () => ({ limit: () => [{ locale: 'en' }] }),
      }),
    });
    insertMock.mockReturnValue({
      values: () => ({
        onConflictDoUpdate: () => Promise.resolve(),
      }),
    });
  });

  it('redirects with calendar=error when state cookie is missing', async () => {
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    const st = stateFor('u1');
    const res = await GET(
      new Request(
        `https://app.example/api/calendar/google/callback?code=c&state=${st}`,
      ),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('calendar=error');
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('redirects with calendar=error on mismatched state', async () => {
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    const st = stateFor('u1');
    const res = await GET(
      new Request(
        `https://app.example/api/calendar/google/callback?code=c&state=${st}`,
        { headers: { cookie: `gcal_oauth_state=${stateFor('other')}` } },
      ),
    );
    expect(res.headers.get('location')).toContain('calendar=error');
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('upserts the connection on a happy path', async () => {
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    exchangeMock.mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      expiresAt: new Date('2030-01-01'),
      accountEmail: 'carla@example.com',
    });
    const st = stateFor('u1');
    const res = await GET(
      new Request(
        `https://app.example/api/calendar/google/callback?code=c&state=${st}`,
        { headers: { cookie: `gcal_oauth_state=${st}` } },
      ),
    );
    expect(res.headers.get('location')).toContain('calendar=connected');
    expect(encryptMock).toHaveBeenCalled();
    expect(insertMock).toHaveBeenCalled();
  });

  it('keeps the stored refresh token when Google omits a new one', async () => {
    let conflictSet: Record<string, unknown> | undefined;
    insertMock.mockReturnValue({
      values: () => ({
        onConflictDoUpdate: (opts: { set: Record<string, unknown> }) => {
          conflictSet = opts.set;
          return Promise.resolve();
        },
      }),
    });
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    exchangeMock.mockResolvedValue({
      accessToken: 'at2',
      refreshToken: null,
      expiresAt: new Date('2030-01-01'),
      accountEmail: 'carla@example.com',
    });
    const st = stateFor('u1');
    const res = await GET(
      new Request(
        `https://app.example/api/calendar/google/callback?code=c&state=${st}`,
        { headers: { cookie: `gcal_oauth_state=${st}` } },
      ),
    );
    expect(res.headers.get('location')).toContain('calendar=connected');
    expect(conflictSet).toBeDefined();
    expect(conflictSet).not.toHaveProperty('refreshTokenEncrypted');
  });

  it('connects on the default stack, where only AUTH_SECRET is set', async () => {
    vi.stubEnv('WA_AUTH_ENCRYPTION_KEY', '');
    vi.stubEnv('APP_ENCRYPTION_KEY', '');
    vi.stubEnv('AUTH_SECRET', 'test-secret-at-least-32-characters-long');
    try {
      ensureUserMock.mockResolvedValue({ id: 'u1' });
      exchangeMock.mockResolvedValue({
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
        accountEmail: 'carla@example.com',
      });
      const st = stateFor('u1');
      const res = await GET(
        new Request(
          `https://app.example/api/calendar/google/callback?code=c&state=${st}`,
          { headers: { cookie: `gcal_oauth_state=${st}` } },
        ),
      );
      expect(res.headers.get('location')).toContain('calendar=connected');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
