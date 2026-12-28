import { randomBytes } from 'node:crypto';
import { encryptSecret, resolveSettingsEncryptionKey } from '@reeltor/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTokens, syncConnectionBusy, pushViewingEvent } from '../src/calendar-sync.js';

const provider = {
  id: 'google',
  scopes: [],
  exchangeCode: vi.fn(),
  refresh: vi.fn(),
  listBusy: vi.fn(),
  upsertEvent: vi.fn(),
  deleteEvent: vi.fn(),
};

const connection = {
  id: 'c1',
  userId: 'u1',
  provider: 'google',
  externalCalendarId: 'primary',
  readBusyEnabled: true,
  writeEventsEnabled: true,
};

describe('syncConnectionBusy', () => {
  beforeEach(() => vi.clearAllMocks());

  it('replaces the cached window wholesale', async () => {
    provider.listBusy.mockResolvedValue([
      {
        startUtc: new Date('2026-07-30T10:00:00Z'),
        endUtc: new Date('2026-07-30T11:00:00Z'),
      },
    ]);
    const replace = vi.fn();
    const n = await syncConnectionBusy({
      connection,
      provider,
      tokens: {
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
      },
      now: new Date('2026-07-29T00:00:00Z'),
      horizonDays: 21,
      replaceBusyBlocks: replace,
    });
    expect(n).toBe(1);
    expect(replace).toHaveBeenCalledWith('c1', 'u1', expect.any(Array));
  });

  it('does nothing when the agent disabled busy-read', async () => {
    const replace = vi.fn();
    const n = await syncConnectionBusy({
      connection: { ...connection, readBusyEnabled: false },
      provider,
      tokens: {
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
      },
      now: new Date(),
      horizonDays: 21,
      replaceBusyBlocks: replace,
    });
    expect(n).toBe(0);
    expect(provider.listBusy).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('leaves the cache untouched when the provider call fails', async () => {
    provider.listBusy.mockRejectedValue(new Error('503'));
    const replace = vi.fn();
    await expect(
      syncConnectionBusy({
        connection,
        provider,
        tokens: {
          accessToken: 'at',
          refreshToken: 'rt',
          expiresAt: new Date('2030-01-01'),
        },
        now: new Date(),
        horizonDays: 21,
        replaceBusyBlocks: replace,
      }),
    ).rejects.toThrow('503');
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('pushViewingEvent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates the event and records the mapping', async () => {
    provider.upsertEvent.mockResolvedValue('evt1');
    const record = vi.fn();
    await pushViewingEvent({
      connection,
      provider,
      tokens: {
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
      },
      viewing: {
        id: 'v1',
        startAt: new Date('2026-07-30T18:00:00Z'),
        endAt: new Date('2026-07-30T18:30:00Z'),
        status: 'confirmed',
        buyerName: 'Ana',
        listingLabel: 'Palermo 1200',
      },
      existingEventId: null,
      recordMapping: record,
    });
    expect(provider.upsertEvent).toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith('v1', 'c1', 'evt1', 'confirmed');
  });

  it('deletes the event when the viewing is cancelled', async () => {
    await pushViewingEvent({
      connection,
      provider,
      tokens: {
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
      },
      viewing: {
        id: 'v1',
        startAt: new Date('2026-07-30T18:00:00Z'),
        endAt: new Date('2026-07-30T18:30:00Z'),
        status: 'cancelled',
        buyerName: 'Ana',
        listingLabel: null,
      },
      existingEventId: 'evt1',
      recordMapping: vi.fn(),
    });
    expect(provider.deleteEvent).toHaveBeenCalledWith(
      expect.objectContaining({ externalEventId: 'evt1' }),
    );
    expect(provider.upsertEvent).not.toHaveBeenCalled();
  });

  it('is a no-op when the agent disabled event writing', async () => {
    await pushViewingEvent({
      connection: { ...connection, writeEventsEnabled: false },
      provider,
      tokens: {
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date('2030-01-01'),
      },
      viewing: {
        id: 'v1',
        startAt: new Date(),
        endAt: new Date(),
        status: 'confirmed',
        buyerName: null,
        listingLabel: null,
      },
      existingEventId: null,
      recordMapping: vi.fn(),
    });
    expect(provider.upsertEvent).not.toHaveBeenCalled();
    expect(provider.deleteEvent).not.toHaveBeenCalled();
  });
});

describe('loadTokens after an encryption key change', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('still reads tokens stored under the previous key', async () => {
    const oldAuthSecret = randomBytes(48).toString('base64');
    const oldKey = resolveSettingsEncryptionKey({ AUTH_SECRET: oldAuthSecret });
    vi.stubEnv('WA_AUTH_ENCRYPTION_KEY', '');
    vi.stubEnv('APP_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('APP_ENCRYPTION_KEY_PREVIOUS', oldAuthSecret);

    const tokens = await loadTokens(
      {
        id: 'c1',
        provider: 'google',
        accessTokenEncrypted: encryptSecret('at', oldKey),
        refreshTokenEncrypted: encryptSecret('rt', oldKey),
        tokenExpiresAt: new Date(Date.now() + 3_600_000),
      },
      provider,
    );
    expect(tokens).toMatchObject({ accessToken: 'at', refreshToken: 'rt' });
  });
});
