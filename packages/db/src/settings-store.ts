import { hkdfSync } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db as defaultDb } from './client';
import { instanceSettings } from './schema';
import { decryptSecretWithRotation, encryptSecret } from './secret-crypto';

export const SETTINGS_INVALIDATION_CHANNEL = 'reeltor:settings:invalidated';

export type SettingGroup =
  | 'branding'
  | 'auth'
  | 'captcha'
  | 'llm'
  | 'storage'
  | 'email'
  | 'telegram'
  | 'whatsapp'
  | 'video'
  | 'tts'
  | 'google_calendar'
  | 'geocoding'
  | 'seo';

export interface SettingDefinition {
  key: string;
  group: SettingGroup;
  isSecret: boolean;
  defaultValue?: string;
  envAliases?: readonly string[];
  /** Values treated as unset when read from process.env (e.g. 'placeholder'). */
  ignoreEnvValues?: readonly string[];
}

export const SETTINGS_CATALOG: readonly SettingDefinition[] = [
  // Branding & runtime instance config
  { key: 'PRODUCT_NAME', group: 'branding', isSecret: false, defaultValue: 'Realtor' },
  { key: 'COMPANY_NAME', group: 'branding', isSecret: false },
  { key: 'LEGAL_ENTITY', group: 'branding', isSecret: false },
  { key: 'LOGO_URL', group: 'branding', isSecret: false },
  { key: 'BRAND_COLOR', group: 'branding', isSecret: false },
  { key: 'SUPPORT_EMAIL', group: 'branding', isSecret: false },
  { key: 'SECURITY_EMAIL', group: 'branding', isSecret: false },
  { key: 'LEGAL_TERMS_URL', group: 'branding', isSecret: false },
  { key: 'LEGAL_PRIVACY_URL', group: 'branding', isSecret: false },
  { key: 'PRIMARY_AGENT', group: 'branding', isSecret: false },
  { key: 'APP_URL', group: 'branding', isSecret: false, defaultValue: 'http://localhost:3000' },
  { key: 'REGISTRATION_MODE', group: 'auth', isSecret: false, defaultValue: 'invite' },

  // Auth / Google OAuth
  {
    key: 'AUTH_GOOGLE_ID',
    group: 'auth',
    isSecret: false,
    ignoreEnvValues: ['placeholder'],
  },
  {
    key: 'AUTH_GOOGLE_SECRET',
    group: 'auth',
    isSecret: true,
    ignoreEnvValues: ['placeholder'],
  },

  // Captcha
  { key: 'CAPTCHA_PROVIDER', group: 'captcha', isSecret: false, defaultValue: 'none' },
  {
    key: 'TURNSTILE_SITE_KEY',
    group: 'captcha',
    isSecret: false,
    envAliases: ['NEXT_PUBLIC_TURNSTILE_SITE_KEY'],
  },
  { key: 'TURNSTILE_SECRET_KEY', group: 'captcha', isSecret: true },
  { key: 'ALTCHA_HMAC_KEY', group: 'captcha', isSecret: true },

  // Unified OpenAI-compatible LLM & STT
  { key: 'LLM_BASE_URL', group: 'llm', isSecret: false },
  {
    key: 'LLM_API_KEY',
    group: 'llm',
    isSecret: true,
    envAliases: ['OPENROUTER_API_KEY'],
    ignoreEnvValues: ['placeholder'],
  },
  {
    key: 'LLM_MODEL',
    group: 'llm',
    isSecret: false,
    envAliases: ['OPENROUTER_CHAT_MODEL'],
  },
  { key: 'LLM_VISION_MODEL', group: 'llm', isSecret: false },
  { key: 'LLM_IMAGE_MODEL', group: 'llm', isSecret: false },
  { key: 'LLM_JSON_MODE', group: 'llm', isSecret: false, defaultValue: 'auto' },
  { key: 'STT_BASE_URL', group: 'llm', isSecret: false },
  { key: 'STT_API_KEY', group: 'llm', isSecret: true },
  { key: 'STT_MODEL', group: 'llm', isSecret: false },

  // Storage (local or S3-compatible / R2 aliases)
  { key: 'STORAGE_DRIVER', group: 'storage', isSecret: false, defaultValue: 'local' },
  { key: 'STORAGE_DIR', group: 'storage', isSecret: false, defaultValue: '/data/storage' },
  { key: 'S3_ENDPOINT', group: 'storage', isSecret: false, envAliases: ['R2_ENDPOINT'] },
  { key: 'S3_BUCKET', group: 'storage', isSecret: false, envAliases: ['R2_BUCKET'] },
  { key: 'S3_REGION', group: 'storage', isSecret: false, defaultValue: 'auto' },
  { key: 'S3_ACCESS_KEY_ID', group: 'storage', isSecret: true, envAliases: ['R2_ACCESS_KEY_ID'] },
  {
    key: 'S3_SECRET_ACCESS_KEY',
    group: 'storage',
    isSecret: true,
    envAliases: ['R2_SECRET_ACCESS_KEY'],
  },
  {
    key: 'S3_PUBLIC_BASE_URL',
    group: 'storage',
    isSecret: false,
    envAliases: ['R2_PUBLIC_BASE_URL'],
  },
  { key: 'S3_FORCE_PATH_STYLE', group: 'storage', isSecret: false, defaultValue: 'false' },
  { key: 'S3_PROXY_UPLOADS', group: 'storage', isSecret: false, defaultValue: 'false' },

  // Unified Email Transport
  { key: 'EMAIL_PROVIDER', group: 'email', isSecret: false, defaultValue: 'log' },
  { key: 'EMAIL_FROM', group: 'email', isSecret: false, envAliases: ['RESEND_FROM'] },
  { key: 'SMTP_HOST', group: 'email', isSecret: false },
  { key: 'SMTP_PORT', group: 'email', isSecret: false, defaultValue: '587' },
  { key: 'SMTP_USER', group: 'email', isSecret: false },
  { key: 'SMTP_PASS', group: 'email', isSecret: true },
  { key: 'SMTP_SECURE', group: 'email', isSecret: false, defaultValue: 'false' },
  { key: 'RESEND_API_KEY', group: 'email', isSecret: true },

  // Messaging: Telegram
  { key: 'TELEGRAM_BOT_TOKEN', group: 'telegram', isSecret: true },
  { key: 'TELEGRAM_WEBHOOK_SECRET', group: 'telegram', isSecret: true },
  { key: 'TELEGRAM_MODE', group: 'telegram', isSecret: false, defaultValue: 'polling' },

  // Messaging: WhatsApp (disabled | meta-cloud | evolution)
  { key: 'WA_TRANSPORT', group: 'whatsapp', isSecret: false, defaultValue: 'disabled' },
  { key: 'WA_META_ACCESS_TOKEN', group: 'whatsapp', isSecret: true },
  { key: 'WA_META_PHONE_NUMBER_ID', group: 'whatsapp', isSecret: false },
  { key: 'WA_META_DISPLAY_PHONE_NUMBER', group: 'whatsapp', isSecret: false },
  { key: 'WA_META_VERIFY_TOKEN', group: 'whatsapp', isSecret: true },
  { key: 'WA_META_APP_SECRET', group: 'whatsapp', isSecret: true },
  { key: 'EVOLUTION_API_URL', group: 'whatsapp', isSecret: false },
  { key: 'EVOLUTION_API_KEY', group: 'whatsapp', isSecret: true },
  {
    key: 'EVOLUTION_INSTANCE_NAME',
    group: 'whatsapp',
    isSecret: false,
    envAliases: ['EVOLUTION_INSTANCE_PREFIX'],
  },

  // Video engine
  { key: 'VIDEO_ENGINE', group: 'video', isSecret: false, defaultValue: 'slideshow' },
  { key: 'VIDEO_BASE_URL', group: 'video', isSecret: false },
  { key: 'VIDEO_API_KEY', group: 'video', isSecret: true },
  { key: 'FAL_API_KEY', group: 'video', isSecret: true, envAliases: ['FAL_KEY'] },
  {
    key: 'GOOGLE_AI_API_KEY',
    group: 'video',
    isSecret: true,
    envAliases: ['VEO_API_KEY', 'GEMINI_API_KEY'],
  },

  // TTS
  { key: 'TTS_PROVIDER', group: 'tts', isSecret: false, defaultValue: 'none' },
  { key: 'TTS_BASE_URL', group: 'tts', isSecret: false },
  { key: 'TTS_API_KEY', group: 'tts', isSecret: true },
  { key: 'TTS_VOICE', group: 'tts', isSecret: false },
  { key: 'ELEVENLABS_API_KEY', group: 'tts', isSecret: true },

  // Google Calendar
  { key: 'GOOGLE_CALENDAR_CLIENT_ID', group: 'google_calendar', isSecret: false },
  { key: 'GOOGLE_CALENDAR_CLIENT_SECRET', group: 'google_calendar', isSecret: true },

  // Geocoding
  { key: 'GEOCODER_BASE_URL', group: 'geocoding', isSecret: false },
  { key: 'GEOCODER_REVERSE_URL', group: 'geocoding', isSecret: false },
  { key: 'GEOCODER_EMAIL', group: 'geocoding', isSecret: false },
  { key: 'GEOCODER_API_KEY', group: 'geocoding', isSecret: true },
  { key: 'GEOCODER_USER_AGENT', group: 'geocoding', isSecret: false },

  // SEO, AEO & AI Discovery
  { key: 'GOOGLE_SITE_VERIFICATION', group: 'seo', isSecret: false },
  { key: 'BING_SITE_VERIFICATION', group: 'seo', isSecret: false },
  { key: 'INDEXNOW_KEY', group: 'seo', isSecret: false },
  { key: 'AI_CRAWLERS_POLICY', group: 'seo', isSecret: false, defaultValue: 'allow' },
  { key: 'PUBLIC_AI_DISCOVERY_ENABLED', group: 'seo', isSecret: false, defaultValue: 'true' },
];

export const SETTINGS_CATALOG_BY_KEY = new Map<string, SettingDefinition>(
  SETTINGS_CATALOG.map((def) => [def.key, def]),
);

export class SettingsLockedError extends Error {
  constructor() {
    super('Instance settings are locked by SETTINGS_LOCK_ENV=true');
    this.name = 'SettingsLockedError';
  }
}

export class SettingsEncryptionKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsEncryptionKeyError';
  }
}

export interface RedisPublisherLike {
  publish(channel: string, message: string): Promise<unknown>;
}

export interface RedisSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

const HKDF_SALT = 'reeltor:instance-settings:v1';
const HKDF_INFO = 'aes-256-gcm-key';
const KEY_BYTES = 32;

function normalizeKeyMaterial(raw: string): string {
  const trimmed = raw.trim();
  // Exact 32-byte base64 key.
  try {
    const b64 = Buffer.from(trimmed, 'base64');
    if (b64.length === KEY_BYTES && b64.toString('base64') === trimmed) {
      return trimmed;
    }
  } catch {
    // fall through
  }
  // Exact 32-byte hex key (64 hex chars).
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex').toString('base64');
  }
  // Arbitrary secret string: derive 32-byte key deterministically via HKDF-SHA256.
  const derived = hkdfSync('sha256', Buffer.from(trimmed, 'utf8'), HKDF_SALT, HKDF_INFO, KEY_BYTES);
  return Buffer.from(derived).toString('base64');
}

/**
 * Derive a 32-byte base64 AES-256-GCM key for instance_settings:
 *  - Uses APP_ENCRYPTION_KEY when set
 *  - Falls back to HKDF-SHA256(AUTH_SECRET) when APP_ENCRYPTION_KEY is unset
 */
export function resolveSettingsEncryptionKey(
  envSource: Record<string, string | undefined> = process.env,
): string {
  const explicit = envSource.APP_ENCRYPTION_KEY?.trim();
  if (explicit && explicit !== 'placeholder') {
    return normalizeKeyMaterial(explicit);
  }
  const authSecret = envSource.AUTH_SECRET?.trim();
  if (authSecret && authSecret !== 'placeholder') {
    const derived = hkdfSync(
      'sha256',
      Buffer.from(authSecret, 'utf8'),
      HKDF_SALT,
      HKDF_INFO,
      KEY_BYTES,
    );
    return Buffer.from(derived).toString('base64');
  }
  throw new SettingsEncryptionKeyError(
    'Neither APP_ENCRYPTION_KEY nor AUTH_SECRET is configured for encrypting instance_settings.',
  );
}

export function resolvePreviousSettingsEncryptionKey(
  envSource: Record<string, string | undefined> = process.env,
): string | null {
  return resolvePreviousSettingsEncryptionKeys(envSource)[0] ?? null;
}

/**
 * Every key that older rows may be encrypted with. An AUTH_SECRET is always run
 * through HKDF, even when it is itself a valid raw key (`openssl rand -base64 32`),
 * so an old AUTH_SECRET passed as PREVIOUS has to be tried in both forms.
 */
export function resolvePreviousSettingsEncryptionKeys(
  envSource: Record<string, string | undefined> = process.env,
): string[] {
  const keys: string[] = [];
  const prev = envSource.APP_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (prev && prev !== 'placeholder') {
    keys.push(normalizeKeyMaterial(prev), resolveSettingsEncryptionKey({ AUTH_SECRET: prev }));
  }
  // APP_ENCRYPTION_KEY was added to an instance that had been encrypting with
  // the AUTH_SECRET-derived key: keep reading what is already stored.
  const explicit = envSource.APP_ENCRYPTION_KEY?.trim();
  const authSecret = envSource.AUTH_SECRET?.trim();
  if (explicit && explicit !== 'placeholder' && authSecret && authSecret !== 'placeholder') {
    keys.push(resolveSettingsEncryptionKey({ AUTH_SECRET: authSecret }));
  }
  return [...new Set(keys)];
}

/** True when GitOps env-only lock is active (SETTINGS_LOCK_ENV=true|1). */
export function isSettingsLocked(
  envSource: Record<string, string | undefined> = process.env,
): boolean {
  const raw = envSource.SETTINGS_LOCK_ENV?.trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

/** Mask a secret for display in admin responses; never returns the full secret. */
export function maskSecretValue(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.length <= 8) return '••••';
  return `••••••••${value.slice(-4)}`;
}

/** True when a submitted UI value is an unchanged masked secret placeholder. */
export function isMaskedPlaceholder(value: string): boolean {
  return value.startsWith('••••');
}

interface CachedDbRow {
  value: string | null;
  isSecret: boolean;
  updatedAt: Date;
}

interface SettingsCacheState {
  rows: Map<string, CachedDbRow>;
  loadedAt: number;
}

const DEFAULT_CACHE_TTL_MS = 30_000;
let _cache: SettingsCacheState | null = null;
let _cacheTtlMs = DEFAULT_CACHE_TTL_MS;
let _invalidationPublisher: RedisPublisherLike | null = null;

export function setSettingsCacheTtlMs(ttlMs: number): void {
  _cacheTtlMs = Math.max(0, ttlMs);
}

export function invalidateSettingsCache(): void {
  _cache = null;
}

export function registerSettingsInvalidationPublisher(
  publisher: RedisPublisherLike | null,
): void {
  _invalidationPublisher = publisher;
}

export async function publishSettingsInvalidation(
  publisher: RedisPublisherLike | null = _invalidationPublisher,
  keys?: string[],
): Promise<void> {
  if (!publisher) return;
  try {
    await publisher.publish(
      SETTINGS_INVALIDATION_CHANNEL,
      JSON.stringify({ ts: Date.now(), keys: keys ?? [] }),
    );
  } catch {
    // Best-effort: local cache is already invalidated; remote workers will refresh on TTL.
  }
}

export async function subscribeSettingsInvalidation(
  subscriber: RedisSubscriberLike,
  onInvalidate?: () => void,
): Promise<void> {
  await subscriber.subscribe(SETTINGS_INVALIDATION_CHANNEL);
  subscriber.on('message', (channel: string) => {
    if (channel === SETTINGS_INVALIDATION_CHANNEL) {
      invalidateSettingsCache();
      onInvalidate?.();
    }
  });
}

function looksLikeCryptoEnvelope(raw: string): boolean {
  return raw.startsWith('{') && raw.includes('"alg":"aes-256-gcm"');
}

function decodeStoredValue(
  raw: string | null,
  isSecret: boolean,
  envSource: Record<string, string | undefined>,
  encryptionKeyB64?: string,
  previousKeyB64?: string | null,
): string | null {
  if (raw === null) return null;
  if (!isSecret && !looksLikeCryptoEnvelope(raw)) {
    return raw;
  }
  const primary = encryptionKeyB64 ?? resolveSettingsEncryptionKey(envSource);
  const previous =
    previousKeyB64 !== undefined
      ? previousKeyB64
      : resolvePreviousSettingsEncryptionKeys(envSource);
  return decryptSecretWithRotation(raw, primary, previous);
}

export interface SettingsStoreOptions {
  db?: typeof defaultDb;
  env?: Record<string, string | undefined>;
  encryptionKeyB64?: string;
  previousKeyB64?: string | null;
  bypassCache?: boolean;
}

/** Written by deploy/backup/backup.sh after each successful backup. */
const BACKUP_HEARTBEAT_KEY = 'system.backup_heartbeat';

/** JSON `{ at, offsite }` of the last successful backup, or null if none reported. */
export async function readBackupHeartbeat(
  database: typeof defaultDb = defaultDb,
): Promise<string | null> {
  const [row] = await database
    .select({ value: instanceSettings.valueEncrypted })
    .from(instanceSettings)
    .where(eq(instanceSettings.key, BACKUP_HEARTBEAT_KEY))
    .limit(1);
  return row?.value ?? null;
}

/** The daily job runs only while the `backup` Compose profile is on. */
export function isBackupScheduled(
  envSource: Record<string, string | undefined> = process.env,
): boolean {
  return (envSource.COMPOSE_PROFILES ?? '')
    .split(',')
    .some((profile) => profile.trim() === 'backup');
}

/**
 * Store every secret that still needs a previous key under the current one, so
 * the previous key can be removed. Runs on worker start. The update is skipped
 * when an admin saved a new value in the meantime.
 */
export async function reencryptSettings(
  opts: Pick<SettingsStoreOptions, 'db' | 'env'> = {},
): Promise<{ reencrypted: number; unreadable: string[] }> {
  const database = opts.db ?? defaultDb;
  const envSource = opts.env ?? process.env;
  const primary = resolveSettingsEncryptionKey(envSource);
  const previous = resolvePreviousSettingsEncryptionKeys(envSource);
  const unreadable: string[] = [];
  let reencrypted = 0;

  for (const row of await database.select().from(instanceSettings)) {
    const stored = row.valueEncrypted;
    if (!stored || !looksLikeCryptoEnvelope(stored)) continue;
    try {
      decryptSecretWithRotation(stored, primary);
      continue;
    } catch {
      // Not under the current key.
    }
    let plain: string;
    try {
      plain = decryptSecretWithRotation(stored, primary, previous);
    } catch {
      unreadable.push(row.key);
      continue;
    }
    await database
      .update(instanceSettings)
      .set({ valueEncrypted: encryptSecret(plain, primary) })
      .where(and(eq(instanceSettings.key, row.key), eq(instanceSettings.valueEncrypted, stored)));
    reencrypted += 1;
  }
  return { reencrypted, unreadable };
}

async function loadDbSettingsMap(
  opts: SettingsStoreOptions = {},
): Promise<Map<string, CachedDbRow>> {
  const now = Date.now();
  const useSharedCache = !opts.db && !opts.bypassCache && !opts.env && !opts.encryptionKeyB64;
  if (useSharedCache && _cache && now - _cache.loadedAt < _cacheTtlMs) {
    return _cache.rows;
  }

  const database = opts.db ?? defaultDb;
  const envSource = opts.env ?? process.env;
  const map = new Map<string, CachedDbRow>();

  try {
    const rows = await database.select().from(instanceSettings);
    for (const row of rows) {
      let decoded: string | null = null;
      if (row.valueEncrypted !== null) {
        try {
          decoded = decodeStoredValue(
            row.valueEncrypted,
            row.isSecret,
            envSource,
            opts.encryptionKeyB64,
            opts.previousKeyB64,
          );
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error(`[settings-store] failed to decrypt setting "${row.key}"`, err);
          decoded = null;
        }
      }
      map.set(row.key, {
        value: decoded,
        isSecret: row.isSecret,
        updatedAt: row.updatedAt,
      });
    }
  } catch (err) {
    // During build phase or before initial migration, DB may be unreachable.
    // Fall back gracefully to process.env + defaults without poisoning the cache.
    if (process.env.NEXT_PHASE !== 'phase-production-build') {
      // eslint-disable-next-line no-console
      console.warn('[settings-store] DB read failed, falling back to env/defaults:', err);
    }
    return map;
  }

  if (useSharedCache) {
    _cache = { rows: map, loadedAt: now };
    // See applyLiveAppUrl().
    const url = resolveFromMap('APP_URL', map, process.env).value;
    if (url) process.env.LIVE_APP_URL = url;
  }
  return map;
}

function readEnvForKey(
  key: string,
  envSource: Record<string, string | undefined>,
): string | undefined {
  const def = SETTINGS_CATALOG_BY_KEY.get(key);
  const candidates = [key, ...(def?.envAliases ?? [])];
  const ignored = new Set(def?.ignoreEnvValues ?? []);
  for (const envName of candidates) {
    const raw = envSource[envName];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (!trimmed || ignored.has(trimmed)) continue;
    return trimmed;
  }
  return undefined;
}

export type SettingSource = 'db' | 'env' | 'default' | 'unset';

export interface ResolvedSetting {
  key: string;
  value: string | undefined;
  source: SettingSource;
  isSecret: boolean;
  updatedAt: Date | null;
}

function resolveFromMap(
  key: string,
  dbMap: Map<string, CachedDbRow>,
  envSource: Record<string, string | undefined>,
): ResolvedSetting {
  const def = SETTINGS_CATALOG_BY_KEY.get(key);
  const locked = isSettingsLocked(envSource);
  const dbRow = locked ? undefined : dbMap.get(key);

  if (dbRow && dbRow.value !== null && dbRow.value.trim() !== '') {
    return {
      key,
      value: dbRow.value,
      source: 'db',
      isSecret: def?.isSecret ?? dbRow.isSecret,
      updatedAt: dbRow.updatedAt,
    };
  }

  const envValue = readEnvForKey(key, envSource);
  if (envValue !== undefined) {
    return {
      key,
      value: envValue,
      source: 'env',
      isSecret: def?.isSecret ?? false,
      updatedAt: null,
    };
  }

  if (def?.defaultValue !== undefined) {
    return {
      key,
      value: def.defaultValue,
      source: 'default',
      isSecret: def.isSecret,
      updatedAt: null,
    };
  }

  return {
    key,
    value: undefined,
    source: 'unset',
    isSecret: def?.isSecret ?? false,
    updatedAt: null,
  };
}

/**
 * Resolve a single setting using `instance_settings (DB) → process.env → safe default`
 * (or `process.env → safe default` when `SETTINGS_LOCK_ENV=true`).
 */
export async function getSetting(
  key: string,
  opts: SettingsStoreOptions = {},
): Promise<string | undefined> {
  const envSource = opts.env ?? process.env;
  if (isSettingsLocked(envSource)) {
    return resolveFromMap(key, new Map(), envSource).value;
  }
  const dbMap = await loadDbSettingsMap(opts);
  return resolveFromMap(key, dbMap, envSource).value;
}

/** Resolve multiple settings in one cached lookup. */
export async function getSettings<const K extends readonly string[]>(
  keys: K,
  opts: SettingsStoreOptions = {},
): Promise<Record<K[number], string | undefined>> {
  const envSource = opts.env ?? process.env;
  const dbMap = isSettingsLocked(envSource)
    ? new Map<string, CachedDbRow>()
    : await loadDbSettingsMap(opts);
  const result = {} as Record<K[number], string | undefined>;
  for (const key of keys) {
    result[key as K[number]] = resolveFromMap(key, dbMap, envSource).value;
  }
  return result;
}

/**
 * Every successful settings load copies the public address saved in Settings to
 * `LIVE_APP_URL`, for the code that builds links and emails without a database
 * lookup. This makes sure of a recent load. `APP_URL` itself stays as
 * started: the request guard trusts it, and a typo in Settings must not lock
 * admins out.
 */
export async function applyLiveAppUrl(): Promise<void> {
  // A failed read leaves the last known address in place.
  await getSetting('APP_URL').catch(() => undefined);
}

/** The public address for links, following Settings. */
export function liveAppUrl(): string {
  return (
    process.env.LIVE_APP_URL?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000'
  );
}

/**
 * Resolve all catalog settings (plus any non-catalog DB overrides) in a single
 * cached lookup for runtime subsystems across web, worker, and shared packages.
 * Resolution order: `instance_settings (DB) → process.env (+ envAliases) → catalog default`
 * (or env + defaults only when `SETTINGS_LOCK_ENV=true`).
 */
export async function getRuntimeSettings(
  opts: SettingsStoreOptions = {},
): Promise<Record<string, string | undefined>> {
  const envSource = opts.env ?? process.env;
  const locked = isSettingsLocked(envSource);
  const dbMap = locked ? new Map<string, CachedDbRow>() : await loadDbSettingsMap(opts);
  const result: Record<string, string | undefined> = {};

  for (const def of SETTINGS_CATALOG) {
    result[def.key] = resolveFromMap(def.key, dbMap, envSource).value;
  }

  if (!locked) {
    for (const [key, row] of dbMap.entries()) {
      if (!(key in result) && row.value !== null && row.value.trim() !== '') {
        result[key] = row.value;
      }
    }
  }

  return result;
}

export interface SetSettingOptions extends SettingsStoreOptions {
  updatedBy?: string | null;
  isSecret?: boolean;
  publisher?: RedisPublisherLike | null;
}

/**
 * Persist or clear a single setting in `instance_settings`.
 * Passing `null` or `""` deletes the DB override so env/default fallback applies.
 */
export async function setSetting(
  key: string,
  value: string | null,
  opts: SetSettingOptions = {},
): Promise<void> {
  await setSettings({ [key]: value }, opts);
}

/**
 * Persist or clear multiple settings atomically in `instance_settings`.
 * Encrypts secret keys with AES-256-GCM, invalidates local cache, and publishes
 * Redis invalidation on `reeltor:settings:invalidated`.
 */
export async function setSettings(
  entries: Record<string, string | null | undefined>,
  opts: SetSettingOptions = {},
): Promise<string[]> {
  const envSource = opts.env ?? process.env;
  if (isSettingsLocked(envSource)) {
    throw new SettingsLockedError();
  }

  const database = opts.db ?? defaultDb;
  const updatedKeys: string[] = [];
  const prepared: Array<{
    key: string;
    deleteRow: boolean;
    valueEncrypted: string | null;
    isSecret: boolean;
  }> = [];

  let cachedEncryptionKey: string | null = null;
  const getEncKey = () => {
    if (!cachedEncryptionKey) {
      cachedEncryptionKey = opts.encryptionKeyB64 ?? resolveSettingsEncryptionKey(envSource);
    }
    return cachedEncryptionKey;
  };

  for (const [key, rawValue] of Object.entries(entries)) {
    if (rawValue === undefined) continue;
    const def = SETTINGS_CATALOG_BY_KEY.get(key);
    const isSecret = opts.isSecret ?? def?.isSecret ?? false;

    if (rawValue === null || rawValue.trim() === '') {
      prepared.push({ key, deleteRow: true, valueEncrypted: null, isSecret });
      updatedKeys.push(key);
      continue;
    }

    // Never overwrite a real secret with its own masked placeholder from a UI form.
    if (isSecret && isMaskedPlaceholder(rawValue)) {
      continue;
    }

    const stored = isSecret ? encryptSecret(rawValue, getEncKey()) : rawValue;
    prepared.push({ key, deleteRow: false, valueEncrypted: stored, isSecret });
    updatedKeys.push(key);
  }

  if (prepared.length === 0) return [];

  await database.transaction(async (tx) => {
    const now = new Date();
    for (const item of prepared) {
      if (item.deleteRow) {
        await tx.delete(instanceSettings).where(eq(instanceSettings.key, item.key));
      } else {
        await tx
          .insert(instanceSettings)
          .values({
            key: item.key,
            valueEncrypted: item.valueEncrypted,
            isSecret: item.isSecret,
            updatedBy: opts.updatedBy ?? null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: instanceSettings.key,
            set: {
              valueEncrypted: item.valueEncrypted,
              isSecret: item.isSecret,
              updatedBy: opts.updatedBy ?? null,
              updatedAt: now,
            },
          });
      }
    }
  });

  invalidateSettingsCache();
  await publishSettingsInvalidation(
    opts.publisher !== undefined ? opts.publisher : _invalidationPublisher,
    updatedKeys,
  );
  return updatedKeys;
}

export interface AdminSettingView {
  key: string;
  group: SettingGroup;
  isSecret: boolean;
  value: string | null;
  isSet: boolean;
  source: SettingSource;
  locked: boolean;
  updatedAt: string | null;
}

/**
 * Return all catalog settings with secret values masked for the admin UI.
 */
export async function listSettingsForAdmin(
  opts: SettingsStoreOptions = {},
): Promise<AdminSettingView[]> {
  const envSource = opts.env ?? process.env;
  const locked = isSettingsLocked(envSource);
  const dbMap = locked ? new Map<string, CachedDbRow>() : await loadDbSettingsMap(opts);

  return SETTINGS_CATALOG.map((def) => {
    const resolved = resolveFromMap(def.key, dbMap, envSource);
    const hasValue = resolved.value !== undefined && resolved.value.length > 0;
    return {
      key: def.key,
      group: def.group,
      isSecret: def.isSecret,
      value: def.isSecret
        ? maskSecretValue(resolved.value)
        : (resolved.value ?? null),
      isSet: hasValue && resolved.source !== 'unset',
      source: resolved.source,
      locked,
      updatedAt: resolved.updatedAt ? resolved.updatedAt.toISOString() : null,
    };
  });
}

// Register process-wide live settings hooks so leaf packages (e.g. @reeltor/storage-notify)
// can resolve DB-backed instance_settings without introducing circular package dependencies.
const _globalSettingsRegistry = globalThis as {
  __reeltorGetSettings__?: typeof getSettings;
  __reeltorGetRuntimeSettings__?: typeof getRuntimeSettings;
};
_globalSettingsRegistry.__reeltorGetSettings__ = getSettings;
_globalSettingsRegistry.__reeltorGetRuntimeSettings__ = getRuntimeSettings;
