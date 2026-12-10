import { beforeEach, describe, expect, it, vi } from 'vitest';

const { selectMock } = vi.hoisted(() => ({ selectMock: vi.fn() }));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<any>('@reeltor/db');
  return { ...actual, db: { select: selectMock } };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  clientIpFromHeaders: vi.fn().mockReturnValue('1.1.1.1'),
}));

import { GET } from './route';

function ctx(token: string) {
  return { params: Promise.resolve({ token }) };
}

describe('GET /api/public/calendar/[token]', () => {
  beforeEach(() => vi.clearAllMocks());

  it('404s on an unknown token without leaking whether it existed', async () => {
    selectMock.mockReturnValue({
      from: () => ({ where: () => ({ limit: () => [] }) }),
    });
    const res = await GET(
      new Request('http://x'),
      ctx('deadbeefdeadbeefdeadbeefdeadbeef'),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('text/plain');
  });

  it('404s on a malformed token before touching the database', async () => {
    const res = await GET(new Request('http://x'), ctx('short'));
    expect(res.status).toBe(404);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it('serves a private, no-store calendar for a valid token', async () => {
    let call = 0;
    selectMock.mockImplementation(() => ({
      from: () => ({
        where: () => ({
          limit: () => {
            call += 1;
            return call === 1
              ? [{ userId: 'u1', displayName: 'Carla', timezone: 'UTC' }]
              : [];
          },
          orderBy: () => ({ limit: () => [] }),
        }),
        leftJoin: () => ({
          where: () => ({
            orderBy: () => ({
              limit: () => [],
            }),
          }),
        }),
      }),
    }));
    const res = await GET(new Request('http://x'), ctx('a'.repeat(32)));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.text()).toContain('BEGIN:VCALENDAR');
  });
});
