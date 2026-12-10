import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OrgNameValidationError,
  parseBrandName,
} from '@reeltor/db/org-name';

const updateSetMock = vi.hoisted(() => vi.fn(() => ({ where: () => Promise.resolve(undefined) })));
const updateMock = vi.hoisted(() =>
  vi.fn(() => ({
    set: updateSetMock,
  })),
);
const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
const { assertNotViewerMock, ViewerReadOnlyError } = vi.hoisted(() => ({
  assertNotViewerMock: vi.fn(),
  ViewerReadOnlyError: class ViewerReadOnlyError extends Error {},
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn().mockResolvedValue({
    id: 'u1',
    brandName: null,
    brandLogoR2Key: null,
  }),
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('@reeltor/db', () => {
  class OrgError extends Error {
    constructor(
      message: string,
      public readonly code: string,
    ) {
      super(message);
      this.name = 'OrgError';
    }
  }
  class CapReachedError extends Error {
    kind = 'video';
    cap = 0;
  }
  class InvitationError extends Error {
    constructor(
      message: string,
      public readonly code: string,
    ) {
      super(message);
      this.name = 'InvitationError';
    }
  }
  return {
    db: {
      update: updateMock,
    },
    users: {
      id: 'users.id',
    },
    OrgError,
    CapReachedError,
    InvitationError,
    isOrgNameErrorCode: (code: string) =>
      code === 'name_too_short' ||
      code === 'name_too_long' ||
      code === 'name_invalid',
    validateBrandName: (raw: string | null | undefined) => {
      try {
        return parseBrandName(raw);
      } catch (err) {
        if (err instanceof OrgNameValidationError) {
          throw new OrgError(err.code, err.code);
        }
        throw err;
      }
    },
  };
});
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
  ForbiddenError: class ForbiddenError extends Error {},
}));

import { GET, PATCH } from './route';
import { ensureUser } from '@/lib/ensure-user';

function patchReq(body: unknown): Request {
  return new Request('http://localhost/api/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Supplementary-plane emoji (1 code point, 2 UTF-16 code units). */
const EMOJI = '🎯';

describe('GET /api/me profile projection', () => {
  it('returns the allowlisted profile and never passwordHash', async () => {
    vi.mocked(ensureUser).mockResolvedValueOnce({
      id: 'u1',
      email: 'agent@example.com',
      emailVerified: new Date('2026-01-01T00:00:00.000Z'),
      name: 'Agent',
      image: null,
      locale: 'en',
      brandName: 'Studio',
      brandLogoR2Key: null,
      firstLeadCelebratedAt: null,
      marketingOptOutAt: null,
      passwordHash: 'scrypt$secret',
      passwordUpdatedAt: null,
      role: 'member',
      sessionVersion: 1,
      failedLoginAttempts: 0,
      lockedUntil: null,
      isDemo: false,
      activeOrgId: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.user).toMatchObject({
      id: 'u1',
      email: 'agent@example.com',
      brandName: 'Studio',
    });
    expect(body.user).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(body)).not.toContain('scrypt$secret');
  });
});

describe('PATCH /api/me upload keys', () => {
  beforeEach(() => {
    updateMock.mockClear();
    updateSetMock.mockClear();
    checkUploadedObjectSizeMock.mockReset();
    assertNotViewerMock.mockReset().mockResolvedValue({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
  });

  it('denies an active Team Viewer before R2 or DB mutation', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    const res = await PATCH(
      patchReq({ brandLogoR2Key: 'uploads/u1/logo.png' }),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(checkUploadedObjectSizeMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('permits the same actor after switching to Personal', async () => {
    assertNotViewerMock.mockResolvedValueOnce({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
    checkUploadedObjectSizeMock.mockResolvedValueOnce({ ok: true });

    const res = await PATCH(patchReq({ brandName: 'Personal Brand' }));

    expect(res.status).toBe(200);
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ brandName: 'Personal Brand' }),
    );
  });

  it('rejects an over-cap brandLogoR2Key before updating the user row', async () => {
    assertNotViewerMock.mockResolvedValueOnce({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
    checkUploadedObjectSizeMock.mockResolvedValueOnce({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: 100,
      gotBytes: 101,
    });

    const res = await PATCH(
      patchReq({ brandLogoR2Key: 'uploads/u1/huge-logo.png' }),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      error: 'file_too_large',
      maxBytes: 100,
      gotBytes: 101,
    });
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/me invalid_body (no raw Zod leakage)', () => {
  beforeEach(() => {
    updateMock.mockClear();
    updateSetMock.mockClear();
    checkUploadedObjectSizeMock.mockReset();
    assertNotViewerMock.mockReset().mockResolvedValue({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
  });

  it('returns stable invalid_body without details for non-object JSON', async () => {
    const res = await PATCH(patchReq('not-an-object'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'invalid_body' });
    expect(body).not.toHaveProperty('details');
    expect(body).not.toHaveProperty('detail');
    expect(JSON.stringify(body)).not.toMatch(/Zod|Expected|invalid_type/i);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('returns stable invalid_body when brandName is a non-string type', async () => {
    const res = await PATCH(patchReq({ brandName: 12345 }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'invalid_body' });
    expect(body).not.toHaveProperty('details');
    expect(JSON.stringify(body)).not.toMatch(/Zod|Expected|number/i);
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/me brandName validation (no raw z.string().max bypass)', () => {
  beforeEach(() => {
    updateMock.mockClear();
    updateSetMock.mockClear();
    checkUploadedObjectSizeMock.mockReset();
    assertNotViewerMock.mockReset().mockResolvedValue({
      user: { id: 'u1' },
      scope: { kind: 'personal', userId: 'u1' },
    });
  });

  it('accepts 79 ASCII + emoji (80 code points / 81 UTF-16 units)', async () => {
    const at80 = 'A'.repeat(79) + EMOJI;
    expect(at80.length).toBeGreaterThan(80);

    const res = await PATCH(patchReq({ brandName: at80 }));

    expect(res.status).toBe(200);
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ brandName: at80 }),
    );
  });

  it('rejects 81 code points with name_too_long (400)', async () => {
    const at81 = 'A'.repeat(79) + EMOJI + 'B';
    const res = await PATCH(patchReq({ brandName: at81 }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'name_too_long' });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rejects single-char brand with name_too_short (400)', async () => {
    const res = await PATCH(patchReq({ brandName: 'X' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'name_too_short' });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rejects control characters with name_invalid (400)', async () => {
    // C0 + DEL + C1 (U+0080–U+009F) — same Cc class as DB migration 0093.
    for (const brandName of [
      'A\u0000B',
      'Hi\nThere',
      'AB\u007f',
      'A\u0085B', // C1 NEL
      'A\u009FB', // C1 APC
    ]) {
      updateMock.mockClear();
      const res = await PATCH(patchReq({ brandName }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'name_invalid' });
      expect(updateMock).not.toHaveBeenCalled();
    }
  });

  it('rejects unpaired surrogates with name_invalid (400)', async () => {
    const res = await PATCH(patchReq({ brandName: 'A\uD800B' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'name_invalid' });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('rejects format spoofing chars with name_invalid (400)', async () => {
    for (const brandName of [
      'A\u200BB', // ZWSP
      'A\u200CB', // invalid Latin ZWNJ
      'A\u200DB', // invalid non-emoji ZWJ
      'A\u200EB', // LRM
      'A\u202EB', // RLO
      'A\u00ADB', // soft hyphen
      '\u200D\u200D', // invisible joiners only
      '\uFE0F\uFE0F', // variation selectors only
    ]) {
      updateMock.mockClear();
      const res = await PATCH(patchReq({ brandName }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'name_invalid' });
      expect(updateMock).not.toHaveBeenCalled();
    }
  });

  it('accepts family ZWJ emoji brand (narrow Cf exception)', async () => {
    const family = '👨‍👩‍👧';
    const res = await PATCH(patchReq({ brandName: family }));
    expect(res.status).toBe(200);
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ brandName: family }),
    );
  });

  it('accepts Persian ContextJ ZWNJ and contextual emoji variation selectors', async () => {
    for (const brandName of ['می\u200Cرود', '☕️ House']) {
      updateMock.mockClear();
      updateSetMock.mockClear();
      const res = await PATCH(patchReq({ brandName }));
      expect(res.status).toBe(200);
      expect(updateSetMock).toHaveBeenCalledWith(
        expect.objectContaining({ brandName }),
      );
    }
  });

  it('clears brand on null / empty / whitespace (nullable semantics)', async () => {
    for (const brandName of [null, '', '   ']) {
      updateSetMock.mockClear();
      const res = await PATCH(patchReq({ brandName }));
      expect(res.status).toBe(200);
      expect(updateSetMock).toHaveBeenCalledWith(
        expect.objectContaining({ brandName: null }),
      );
    }
  });

  it('NFC-normalizes before persist', async () => {
    const res = await PATCH(patchReq({ brandName: 'e\u0301X' }));
    expect(res.status).toBe(200);
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ brandName: 'éX' }),
    );
  });

  it('leaves brand unchanged when brandName is omitted', async () => {
    const res = await PATCH(patchReq({ brandLogoR2Key: null }));
    expect(res.status).toBe(200);
    expect(updateSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ brandName: null }),
    );
  });
});
