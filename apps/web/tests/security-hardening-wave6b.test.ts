import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, string | undefined>,
  settingsLocked: false,
  dbUserRow: null as { id: string; emailVerified: Date | null } | null,
  uploadIntentRow: null as {
    id: string;
    status: string;
    expectedContentType: string;
    expectedBytes: number;
    expiresAt: Date;
  } | null,
  autoAcceptPendingInvitation: vi.fn(async () => null),
  notifyWelcome: vi.fn(async () => {}),
  putObjectStream: vi.fn(async () => ({ sizeBytes: 4, sha256: 'abc123' })),
  adminGuardResult: { actor: { id: 'admin-1', email: 'admin@example.com' } },
}));

vi.mock('@reeltor/db', () => {
  const selectChain = () => ({
    from: vi.fn((table: { __name?: string }) => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => {
          if (table?.__name === 'workspaceUploadIntents') {
            return mocks.uploadIntentRow ? [mocks.uploadIntentRow] : [];
          }
          return mocks.dbUserRow ? [mocks.dbUserRow] : [];
        }),
      })),
      limit: vi.fn(async () => [{ userId: 'agent-1' }]),
    })),
  });
  return {
    db: {
      select: vi.fn(selectChain),
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          onConflictDoNothing: vi.fn(async () => {}),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(async () => {}),
        })),
      })),
      delete: vi.fn(() => ({
        where: vi.fn(() => ({ returning: vi.fn(async () => []) })),
      })),
    },
    needsInitialSetup: vi.fn(async () => false),
    users: { __name: 'users', id: 'id', email: 'email', locale: 'locale' },
    accounts: { __name: 'accounts' },
    sessions: { __name: 'sessions' },
    verificationTokens: { __name: 'verificationTokens' },
    agentProfile: { __name: 'agentProfile', userId: 'userId' },
    workspaceUploadIntents: {
      __name: 'workspaceUploadIntents',
      id: 'id',
      objectKey: 'objectKey',
      intentToken: 'intentToken',
      status: 'status',
      expectedContentType: 'expectedContentType',
      expectedBytes: 'expectedBytes',
      expiresAt: 'expiresAt',
    },
    getSettings: vi.fn(async (keys: readonly string[]) => {
      const out: Record<string, string | undefined> = {};
      for (const k of keys) out[k] = mocks.settings[k];
      return out;
    }),
    isSettingsLocked: vi.fn(() => mocks.settingsLocked),
    isMaskedPlaceholder: vi.fn((v: string) => v.startsWith('••••')),
    verifyPassword: vi.fn(async () => false),
    verifyPasswordDummy: vi.fn(async () => {}),
  };
});

vi.mock('next-auth', () => ({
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

vi.mock('@/lib/team-join', () => ({
  autoAcceptPendingInvitation: mocks.autoAcceptPendingInvitation,
}));

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyWelcome: mocks.notifyWelcome,
}));

vi.mock('@reeltor/storage-notify/storage', async () => {
  const actual = await vi.importActual<
    typeof import('@reeltor/storage-notify/storage')
  >('@reeltor/storage-notify/storage');
  return {
    ...actual,
    putObjectStream: mocks.putObjectStream,
  };
});

vi.mock('@/lib/admin', () => ({
  adminGuard: vi.fn(async () => mocks.adminGuardResult),
}));

vi.mock('@/lib/wa-inbound-redis', () => ({
  waInboundPublisher: () => ({ publishInbound: vi.fn(async () => 1) }),
  waInboundBacklog: () => ({ push: vi.fn(async () => {}) }),
}));

import { verifyGoogleOAuthSignIn, verifyMagicLinkSignIn } from '@/auth';
import { runPostUserCreated } from '@/lib/post-user-created';
import {
  __resetLocalReplayClaimsForTests,
  isFailClosedRateLimitKey,
} from '@/lib/rate-limit';
import { POST as telegramWebhookPost } from '@/app/api/telegram/webhook/route';
import {
  computeBlockedStoredSecrets,
  isBlockedIpAddress,
  POST as integrationTestPost,
} from '@/app/api/admin/integrations/[group]/test/route';
import { PUT as uploadPut } from '@/app/api/uploads/[token]/route';
import { GET as mediaGet } from '@/app/api/media/[...key]/route';
import { signUploadToken } from '@reeltor/storage-notify/storage';

describe('Wave 6B Security Hardening regressions', () => {
  beforeEach(() => {
    mocks.settings = {};
    mocks.settingsLocked = false;
    mocks.dbUserRow = null;
    mocks.uploadIntentRow = null;
    mocks.autoAcceptPendingInvitation.mockClear();
    mocks.notifyWelcome.mockClear();
    mocks.putObjectStream.mockClear();
    __resetLocalReplayClaimsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('P0 #1: Google OAuth & Magic Link reject brand-new users in invite and closed modes, allowing only open mode', async () => {
    mocks.dbUserRow = null;

    await expect(
      verifyGoogleOAuthSignIn({
        email: 'stranger@example.com',
        emailVerifiedByProvider: true,
        registrationMode: 'invite',
      }),
    ).resolves.toBe(false);
    await expect(
      verifyGoogleOAuthSignIn({
        email: 'stranger@example.com',
        emailVerifiedByProvider: true,
        registrationMode: 'closed',
      }),
    ).resolves.toBe(false);
    await expect(
      verifyGoogleOAuthSignIn({
        email: 'stranger@example.com',
        emailVerifiedByProvider: true,
        registrationMode: 'open',
      }),
    ).resolves.toBe(true);

    await expect(
      verifyMagicLinkSignIn({
        email: 'stranger@example.com',
        registrationMode: 'invite',
      }),
    ).resolves.toBe(false);
    await expect(
      verifyMagicLinkSignIn({
        email: 'stranger@example.com',
        registrationMode: 'closed',
      }),
    ).resolves.toBe(false);
    await expect(
      verifyMagicLinkSignIn({
        email: 'stranger@example.com',
        registrationMode: 'open',
      }),
    ).resolves.toBe(true);

    // Existing verified user is allowed even in invite/closed mode
    mocks.dbUserRow = { id: 'u-1', emailVerified: new Date() };
    await expect(
      verifyGoogleOAuthSignIn({
        email: 'member@example.com',
        emailVerifiedByProvider: true,
        registrationMode: 'invite',
      }),
    ).resolves.toBe(true);
    await expect(
      verifyMagicLinkSignIn({
        email: 'member@example.com',
        registrationMode: 'closed',
      }),
    ).resolves.toBe(true);
  });

  it('P0 #2: runPostUserCreated NEVER auto-accepts pending invitations when emailVerified is null', async () => {
    await runPostUserCreated({
      id: 'u-unverified',
      email: 'victim@example.com',
      locale: 'en',
      emailVerified: null,
    });
    expect(mocks.autoAcceptPendingInvitation).not.toHaveBeenCalled();

    await runPostUserCreated({
      id: 'u-verified',
      email: 'verified@example.com',
      locale: 'en',
      emailVerified: new Date(),
    });
    expect(mocks.autoAcceptPendingInvitation).toHaveBeenCalledTimes(1);
    expect(mocks.autoAcceptPendingInvitation).toHaveBeenCalledWith({
      email: 'verified@example.com',
      userId: 'u-verified',
    });
  });

  it('P0 #3: Telegram webhook rejects when TELEGRAM_MODE !== webhook and fails closed when secret is unset', async () => {
    // Polling mode (default) -> 404
    mocks.settings = { TELEGRAM_MODE: 'polling', TELEGRAM_WEBHOOK_SECRET: 'sec' };
    const pollingRes = await telegramWebhookPost(
      new Request('https://example.com/api/telegram/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'sec' },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(pollingRes.status).toBe(404);

    // Webhook mode with unset secret -> 401 fail closed
    mocks.settings = { TELEGRAM_MODE: 'webhook', TELEGRAM_WEBHOOK_SECRET: undefined };
    const noSecretRes = await telegramWebhookPost(
      new Request('https://example.com/api/telegram/webhook', {
        method: 'POST',
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(noSecretRes.status).toBe(401);

    // Webhook mode with valid secret -> 200
    mocks.settings = { TELEGRAM_MODE: 'webhook', TELEGRAM_WEBHOOK_SECRET: 'good-secret' };
    const okRes = await telegramWebhookPost(
      new Request('https://example.com/api/telegram/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'good-secret' },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(okRes.status).toBe(200);
  });

  it('P1 #2 & #3: Integration test endpoint blocks canonical IPv6 IMDS, locked overrides, STORAGE_DIR override, and stored-secret exfil', async () => {
    for (const ip of [
      '0:0:0:0:0:ffff:a9fe:a9fe',
      '::ffff:a9fe:a9fe',
      '::ffff:169.254.169.254',
      'fd00:0ec2::254',
      'fd00:ec2::254',
      '64:ff9b::169.254.169.254',
      '64:ff9b::a9fe:a9fe',
      'fe80::1',
      'ff02::1',
      '169.254.169.254',
    ]) {
      expect(isBlockedIpAddress(ip), `expected ${ip} blocked`).toBe(true);
    }

    // Stored secret must NOT be sent when endpoint URL override differs from stored value
    const blocked = computeBlockedStoredSecrets(
      { LLM_BASE_URL: 'https://attacker.tld/v1' },
      { LLM_BASE_URL: 'https://openrouter.ai/api/v1', LLM_API_KEY: 'sk-stored' },
    );
    expect(blocked.has('LLM_API_KEY')).toBe(true);

    // Same URL keeps stored secret allowed
    const allowed = computeBlockedStoredSecrets(
      { LLM_BASE_URL: 'https://openrouter.ai/api/v1/' },
      { LLM_BASE_URL: 'https://openrouter.ai/api/v1', LLM_API_KEY: 'sk-stored' },
    );
    expect(allowed.has('LLM_API_KEY')).toBe(false);

    // Reject overrides when SETTINGS_LOCK_ENV=true
    mocks.settingsLocked = true;
    const lockedRes = await integrationTestPost(
      new Request('https://example.com/api/admin/integrations/llm/test', {
        method: 'POST',
        body: JSON.stringify({ overrides: { LLM_BASE_URL: 'https://attacker.tld' } }),
      }),
      { params: Promise.resolve({ group: 'llm' }) },
    );
    expect(lockedRes.status).toBe(403);

    // Disallow overriding STORAGE_DIR
    mocks.settingsLocked = false;
    const storageDirRes = await integrationTestPost(
      new Request('https://example.com/api/admin/integrations/storage/test', {
        method: 'POST',
        body: JSON.stringify({ overrides: { STORAGE_DIR: '/etc' } }),
      }),
      { params: Promise.resolve({ group: 'storage' }) },
    );
    expect(storageDirRes.status).toBe(400);
  });

  it('P1 #5: PUT /api/uploads/[token] rejects replay on second upload with 409', async () => {
    mocks.uploadIntentRow = {
      id: 'intent-1',
      status: 'issued',
      expectedContentType: 'image/jpeg',
      expectedBytes: 1024,
      expiresAt: new Date(Date.now() + 300_000),
    };
    const token = signUploadToken({
      key: 'uploads/u1/photo.jpg',
      contentType: 'image/jpeg',
      maxBytes: 1024,
      // Fresh per run: the claim lives in Redis and outlasts a quick rerun.
      intentToken: `unique-intent-token-${crypto.randomUUID()}`,
    });

    const makeReq = () =>
      new Request(`https://example.com/api/uploads/${token}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/jpeg' },
        body: new Uint8Array([1, 2, 3, 4]),
      });

    const first = await uploadPut(makeReq(), { params: Promise.resolve({ token }) });
    expect(first.status).toBe(200);

    const replay = await uploadPut(makeReq(), { params: Promise.resolve({ token }) });
    expect(replay.status).toBe(409);
    await expect(replay.json()).resolves.toMatchObject({
      error: 'upload_token_already_used',
    });
  });

  it('P1 #6: marks auth:login:, auth:register:, auth:setup: as fail-closed rate-limit keys', () => {
    expect(isFailClosedRateLimitKey('auth:login:user@example.com')).toBe(true);
    expect(isFailClosedRateLimitKey('auth:login:ip:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('auth:register:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('auth:setup:1.2.3.4')).toBe(true);
  });

  it('P2: GET /api/media blocks case-insensitive .META.JSON sidecar requests', async () => {
    const res = await mediaGet(
      new Request('https://example.com/api/media/uploads/u1/photo.jpg.META.JSON'),
      { params: Promise.resolve({ key: ['uploads', 'u1', 'photo.jpg.META.JSON'] }) },
    );
    expect(res.status).toBe(404);
  });
});
