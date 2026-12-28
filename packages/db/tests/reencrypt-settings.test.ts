import { randomBytes } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '../src/client';
import { instanceSettings } from '../src/schema';
import { encryptSecret } from '../src/secret-crypto';
import { getSetting, reencryptSettings, resolveSettingsEncryptionKey } from '../src/settings-store';

const key32 = () => randomBytes(32).toString('base64');
const KEYS = ['TEST_ROTATED', 'TEST_LOST', 'TEST_PLAIN'];

describe('reencryptSettings', () => {
  afterEach(async () => {
    await db.delete(instanceSettings).where(inArray(instanceSettings.key, KEYS));
  });

  it('lets the previous key be removed after a key change', async () => {
    const oldAuthSecret = key32();
    const env = {
      AUTH_SECRET: key32(),
      APP_ENCRYPTION_KEY: key32(),
      APP_ENCRYPTION_KEY_PREVIOUS: oldAuthSecret,
    };
    const oldKey = resolveSettingsEncryptionKey({ AUTH_SECRET: oldAuthSecret });
    const lost = encryptSecret('gone', key32());
    await db.insert(instanceSettings).values([
      { key: 'TEST_ROTATED', valueEncrypted: encryptSecret('mail-password', oldKey), isSecret: true },
      { key: 'TEST_LOST', valueEncrypted: lost, isSecret: true },
      { key: 'TEST_PLAIN', valueEncrypted: 'public value', isSecret: false },
    ]);

    const result = await reencryptSettings({ env });
    expect(result.reencrypted).toBe(1);
    expect(result.unreadable).toContain('TEST_LOST');

    const { APP_ENCRYPTION_KEY_PREVIOUS: _removed, ...after } = env;
    await expect(getSetting('TEST_ROTATED', { env: after })).resolves.toBe('mail-password');
    await expect(getSetting('TEST_PLAIN', { env: after })).resolves.toBe('public value');
    const rows = await db.select().from(instanceSettings).where(inArray(instanceSettings.key, KEYS));
    expect(rows.find((r) => r.key === 'TEST_LOST')?.valueEncrypted).toBe(lost);
    expect((await reencryptSettings({ env: after })).reencrypted).toBe(0);
  });
});
