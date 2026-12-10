import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression guard for a SILENT MAGIC-LINK LOCKOUT (introduced by cec7dd6).
//
// The Resend provider's sendVerificationRequest override delegates to
// notifySignInLink, which begins `const c = client(); if (!c) return;` —
// client() returns null whenever RESEND_API_KEY is unset. So with the key
// missing the override used to resolve WITHOUT sending and WITHOUT throwing;
// NextAuth then treated it as a successful send and routed the user to the
// "check your email" page though no email was ever sent. The fix makes
// sendSignInVerificationRequest throw BEFORE delegating when the transport
// isn't configured, so NextAuth surfaces a visible error instead.
//
// We import auth.ts only for its extracted, exported override
// (sendSignInVerificationRequest). The heavy deps it pulls in at module load —
// NextAuth, the Drizzle adapter, @reeltor/db — are mocked so the import stays
// light and side-effect-free; notifySignInLink is mocked so we can assert
// delegation (or its absence) without hitting Resend's network.

// Hoisted alongside the vi.mock calls below (vitest lifts both to the top of
// the module), so the factory can close over the same spy we assert on.
const { sendAuthMagicLinkEmail } = vi.hoisted(() => ({
  sendAuthMagicLinkEmail: vi.fn(async () => ({ sent: true, provider: 'resend' })),
}));

vi.mock('next-auth', () => ({
  // auth.ts destructures { auth, handlers, signIn, signOut } off the return.
  default: vi.fn(() => ({
    auth: vi.fn(),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}));

vi.mock('@auth/drizzle-adapter', () => ({
  DrizzleAdapter: vi.fn(() => ({})),
}));

// NOTE: @reeltor/db is intentionally NOT mocked. DrizzleAdapter(db, …) doesn't
// open a connection at construction, and the web suite already runs against a
// real test DB (tests/_setup.ts). Mocking @reeltor/db here would also leak a
// stub `db` into that setup file's single-fork afterAll teardown (which calls
// db.delete), producing a spurious warning.

vi.mock('@reeltor/storage-notify', () => ({
  sendAuthMagicLinkEmail,
}));

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifySignInLink: sendAuthMagicLinkEmail,
  notifyWelcome: vi.fn(async () => {}),
}));

// resolveLocaleFromCookie dynamically imports next/headers; make cookies()
// resolve to a no-op store so the happy path doesn't depend on a request scope.
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));

vi.mock('@/lib/funnel-events', () => ({
  recordFunnelEvent: vi.fn(async () => {}),
}));

import { sendSignInVerificationRequest } from './auth';

describe('sendSignInVerificationRequest (magic-link transport gate)', () => {
  const original = process.env.RESEND_API_KEY;

  beforeEach(() => {
    sendAuthMagicLinkEmail.mockClear();
  });

  afterEach(() => {
    if (original === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = original;
  });

  it('throws when RESEND_API_KEY is unset (no silent "check your email")', async () => {
    delete process.env.RESEND_API_KEY;
    await expect(
      sendSignInVerificationRequest({
        identifier: 'agent@example.com',
        url: 'https://example.com/api/auth/callback/resend?token=abc',
      }),
    ).rejects.toThrow(/RESEND_API_KEY/);
    // It must fail BEFORE delegating — no send attempt may have been made.
    expect(sendAuthMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('throws when RESEND_API_KEY is the empty string (treated as unset)', async () => {
    process.env.RESEND_API_KEY = '';
    await expect(
      sendSignInVerificationRequest({
        identifier: 'agent@example.com',
        url: 'https://example.com/api/auth/callback/resend?token=abc',
      }),
    ).rejects.toThrow(/not configured/);
    expect(sendAuthMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('delegates to sendAuthMagicLinkEmail when RESEND_API_KEY is set', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    await sendSignInVerificationRequest({
      identifier: 'agent@example.com',
      url: 'https://example.com/api/auth/callback/resend?token=xyz',
    });
    expect(sendAuthMagicLinkEmail).toHaveBeenCalledTimes(1);
    expect(sendAuthMagicLinkEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'agent@example.com',
        url: 'https://example.com/api/auth/callback/resend?token=xyz',
      }),
    );
  });
});
