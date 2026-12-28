import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getRuntimeSettings,
  getSetting,
  getSettings,
  invalidateSettingsCache,
  isBackupScheduled,
  isSettingsLocked,
  listSettingsForAdmin,
  maskSecretValue,
  resolvePreviousSettingsEncryptionKey,
  resolveSettingsEncryptionKey,
  setSetting,
  setSettings,
  SETTINGS_CATALOG_BY_KEY,
  SETTINGS_INVALIDATION_CHANNEL,
  SettingsEncryptionKeyError,
  SettingsLockedError,
  subscribeSettingsInvalidation,
  type RedisPublisherLike,
  type RedisSubscriberLike,
} from './settings-store';

interface FakeSettingRow {
  key: string;
  valueEncrypted: string | null;
  isSecret: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}

function createFakeSettingsDb() {
  const store = new Map<string, FakeSettingRow>();
  let selectCalls = 0;

  const makeExecutor = () => ({
    select: () => ({
      from: async () => {
        selectCalls += 1;
        return Array.from(store.values());
      },
    }),
    delete: () => ({
      where: async (cond: unknown) => {
        // Extract key bound in drizzle eq(instanceSettings.key, key)
        const key = extractBoundString(cond);
        if (key) store.delete(key);
      },
    }),
    insert: () => ({
      values: (row: FakeSettingRow) => ({
        onConflictDoUpdate: async () => {
          store.set(row.key, row);
        },
      }),
    }),
  });

  const fakeDb = {
    ...makeExecutor(),
    transaction: async <T>(fn: (tx: ReturnType<typeof makeExecutor>) => Promise<T>) =>
      fn(makeExecutor()),
  };

  return {
    db: fakeDb as unknown as Parameters<typeof getSetting>[1] extends infer O
      ? O extends { db?: infer D }
        ? NonNullable<D>
        : never
      : never,
    store,
    getSelectCalls: () => selectCalls,
  };
}

function extractBoundString(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as { value?: unknown; queryChunks?: unknown[] };
  if (typeof obj.value === 'string') return obj.value;
  if (Array.isArray(obj.queryChunks)) {
    for (const chunk of obj.queryChunks) {
      const found = extractBoundString(chunk);
      if (found) return found;
    }
  }
  return undefined;
}

describe('settings-store encryption key derivation', () => {
  it('derives deterministic 32-byte key from AUTH_SECRET via HKDF when APP_ENCRYPTION_KEY is unset', () => {
    const k1 = resolveSettingsEncryptionKey({ AUTH_SECRET: 'a-very-long-auth-secret-at-least-32-chars' });
    const k2 = resolveSettingsEncryptionKey({ AUTH_SECRET: 'a-very-long-auth-secret-at-least-32-chars' });
    expect(k1).toBe(k2);
    expect(Buffer.from(k1, 'base64').length).toBe(32);
  });

  it('uses explicit 32-byte base64 APP_ENCRYPTION_KEY directly when provided', () => {
    const raw = randomBytes(32).toString('base64');
    expect(resolveSettingsEncryptionKey({ APP_ENCRYPTION_KEY: raw })).toBe(raw);
  });

  it('throws when neither APP_ENCRYPTION_KEY nor AUTH_SECRET is set', () => {
    expect(() => resolveSettingsEncryptionKey({})).toThrow(SettingsEncryptionKeyError);
    expect(() => resolveSettingsEncryptionKey({ AUTH_SECRET: 'placeholder' })).toThrow(
      SettingsEncryptionKeyError,
    );
  });
});

describe('settings-store resolution, encryption, locking, and invalidation', () => {
  const envBase = {
    AUTH_SECRET: 'test-auth-secret-for-hkdf-derivation-32bytes',
  };

  beforeEach(() => {
    invalidateSettingsCache();
  });

  it('resolves in order: DB -> process.env -> catalog default', async () => {
    const fake = createFakeSettingsDb();

    // Catalog default when neither DB nor env set
    expect(await getSetting('PRODUCT_NAME', { db: fake.db, env: envBase })).toBe('Realtor');
    expect(await getSetting('REGISTRATION_MODE', { db: fake.db, env: envBase })).toBe('invite');

    // Env overrides default
    const withEnv = { ...envBase, PRODUCT_NAME: 'EnvBroker' };
    expect(await getSetting('PRODUCT_NAME', { db: fake.db, env: withEnv })).toBe('EnvBroker');

    // DB overrides env
    await setSetting('PRODUCT_NAME', 'DbBroker', { db: fake.db, env: withEnv });
    expect(await getSetting('PRODUCT_NAME', { db: fake.db, env: withEnv })).toBe('DbBroker');

    // Clearing DB value falls back to env
    await setSetting('PRODUCT_NAME', null, { db: fake.db, env: withEnv });
    expect(await getSetting('PRODUCT_NAME', { db: fake.db, env: withEnv })).toBe('EnvBroker');
  });

  it('encrypts secret values in DB with AES-256-GCM and masks them for admin views', async () => {
    const fake = createFakeSettingsDb();
    await setSetting('LLM_API_KEY', 'sk-or-v1-supersecret9876', {
      db: fake.db,
      env: envBase,
    });

    const rawRow = fake.store.get('LLM_API_KEY');
    expect(rawRow?.isSecret).toBe(true);
    expect(rawRow?.valueEncrypted).not.toContain('supersecret9876');
    expect(rawRow?.valueEncrypted).toContain('"alg":"aes-256-gcm"');

    // Decrypted read returns plaintext
    expect(await getSetting('LLM_API_KEY', { db: fake.db, env: envBase })).toBe(
      'sk-or-v1-supersecret9876',
    );

    // Admin view masks secret
    const list = await listSettingsForAdmin({ db: fake.db, env: envBase });
    const llmKey = list.find((s) => s.key === 'LLM_API_KEY');
    expect(llmKey?.isSet).toBe(true);
    expect(llmKey?.source).toBe('db');
    expect(llmKey?.value).toBe('••••••••9876');

    // Submitting the masked placeholder does NOT overwrite the stored secret
    await setSettings({ LLM_API_KEY: '••••••••9876' }, { db: fake.db, env: envBase });
    expect(await getSetting('LLM_API_KEY', { db: fake.db, env: envBase })).toBe(
      'sk-or-v1-supersecret9876',
    );
  });

  it('enforces SETTINGS_LOCK_ENV=true (ignores DB overrides and rejects writes)', async () => {
    const fake = createFakeSettingsDb();
    await setSetting('PRODUCT_NAME', 'DbBroker', { db: fake.db, env: envBase });

    const lockedEnv = { ...envBase, SETTINGS_LOCK_ENV: 'true', PRODUCT_NAME: 'GitOpsBroker' };
    expect(isSettingsLocked(lockedEnv)).toBe(true);
    expect(await getSetting('PRODUCT_NAME', { db: fake.db, env: lockedEnv })).toBe('GitOpsBroker');

    await expect(
      setSetting('PRODUCT_NAME', 'Blocked', { db: fake.db, env: lockedEnv }),
    ).rejects.toThrow(SettingsLockedError);
  });

  it('resolves legacy env aliases (R2_* -> S3_*, OPENROUTER_API_KEY -> LLM_API_KEY)', async () => {
    const fake = createFakeSettingsDb();
    const envWithAliases = {
      ...envBase,
      R2_BUCKET: 'legacy-bucket',
      OPENROUTER_API_KEY: 'sk-or-legacy',
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '0xsitekey',
    };
    const resolved = await getSettings(
      ['S3_BUCKET', 'LLM_API_KEY', 'TURNSTILE_SITE_KEY'] as const,
      { db: fake.db, env: envWithAliases },
    );
    expect(resolved).toEqual({
      S3_BUCKET: 'legacy-bucket',
      LLM_API_KEY: 'sk-or-legacy',
      TURNSTILE_SITE_KEY: '0xsitekey',
    });
  });

  it('publishes and subscribes Redis cache invalidation on reeltor:settings:invalidated', async () => {
    const fake = createFakeSettingsDb();
    const published: Array<{ channel: string; message: string }> = [];
    const publisher: RedisPublisherLike = {
      publish: async (channel, message) => {
        published.push({ channel, message });
      },
    };

    let handler: ((channel: string, message: string) => void) | null = null;
    const subscribedChannels: string[] = [];
    const subscriber: RedisSubscriberLike = {
      subscribe: async (channel) => {
        subscribedChannels.push(channel);
      },
      on: (_event, listener) => {
        handler = listener;
      },
    };

    const onInvalidate = vi.fn();
    await subscribeSettingsInvalidation(subscriber, onInvalidate);
    expect(subscribedChannels).toEqual([SETTINGS_INVALIDATION_CHANNEL]);

    await setSetting('PRODUCT_NAME', 'LiveBrand', {
      db: fake.db,
      env: envBase,
      publisher,
    });
    expect(published).toHaveLength(1);
    expect(published[0]?.channel).toBe(SETTINGS_INVALIDATION_CHANNEL);

    // Trigger subscriber delivery
    handler!(published[0]!.channel, published[0]!.message);
    expect(onInvalidate).toHaveBeenCalledTimes(1);
  });

  it('masks short and long secrets safely', () => {
    expect(maskSecretValue(null)).toBeNull();
    expect(maskSecretValue('')).toBeNull();
    expect(maskSecretValue('short')).toBe('••••');
    expect(maskSecretValue('1234567890abcd')).toBe('••••••••abcd');
  });

  it('resolves video & evolution envAliases, catalogs WA_META_DISPLAY_PHONE_NUMBER, and exposes getRuntimeSettings()', async () => {
    expect(SETTINGS_CATALOG_BY_KEY.has('WA_META_DISPLAY_PHONE_NUMBER')).toBe(true);

    const fake = createFakeSettingsDb();
    await setSetting('PRODUCT_NAME', 'LiveAgency', { db: fake.db, env: envBase });

    const envWithAliases = {
      ...envBase,
      FAL_KEY: 'fal-alias-key',
      VEO_API_KEY: 'veo-alias-key',
      EVOLUTION_INSTANCE_PREFIX: 'custom-evo',
    };
    const runtime = await getRuntimeSettings({ db: fake.db, env: envWithAliases });
    expect(runtime.PRODUCT_NAME).toBe('LiveAgency');
    expect(runtime.FAL_API_KEY).toBe('fal-alias-key');
    expect(runtime.GOOGLE_AI_API_KEY).toBe('veo-alias-key');
    expect(runtime.EVOLUTION_INSTANCE_NAME).toBe('custom-evo');

    // GEMINI_API_KEY alias works when VEO_API_KEY is unset
    const geminiRuntime = await getRuntimeSettings({
      db: fake.db,
      env: { ...envBase, GEMINI_API_KEY: 'gemini-alias-key' },
    });
    expect(geminiRuntime.GOOGLE_AI_API_KEY).toBe('gemini-alias-key');
  });
});

describe('rotating keys on an instance that only had AUTH_SECRET', () => {
  it('reads old secrets when PREVIOUS is an AUTH_SECRET that is also a raw key', async () => {
    const oldAuthSecret = randomBytes(32).toString('base64');
    const { db } = createFakeSettingsDb();
    await setSetting('SMTP_PASS', 'mail-password', { db, env: { AUTH_SECRET: oldAuthSecret } });

    const env = {
      AUTH_SECRET: randomBytes(48).toString('base64'),
      APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      APP_ENCRYPTION_KEY_PREVIOUS: oldAuthSecret,
    };
    await expect(getSetting('SMTP_PASS', { db, env })).resolves.toBe('mail-password');
  });
});

describe('isBackupScheduled', () => {
  it('follows the backup Compose profile', () => {
    expect(isBackupScheduled({ COMPOSE_PROFILES: 'minio, backup' })).toBe(true);
    expect(isBackupScheduled({ COMPOSE_PROFILES: 'backup-offsite' })).toBe(false);
    expect(isBackupScheduled({})).toBe(false);
  });
});

describe('adding APP_ENCRYPTION_KEY to a running instance', () => {
  it('still reads secrets stored under the AUTH_SECRET-derived key', async () => {
    // `openssl rand -base64 32`: also a valid raw AES key, so passing it as
    // APP_ENCRYPTION_KEY_PREVIOUS would not reproduce the derived key.
    const authSecret = randomBytes(32).toString('base64');
    const { db } = createFakeSettingsDb();
    await setSetting('SMTP_PASS', 'mail-password', { db, env: { AUTH_SECRET: authSecret } });

    const env = {
      AUTH_SECRET: authSecret,
      APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    };
    await expect(getSetting('SMTP_PASS', { db, env })).resolves.toBe('mail-password');
    expect(resolvePreviousSettingsEncryptionKey({ AUTH_SECRET: authSecret })).toBeNull();
  });
});
