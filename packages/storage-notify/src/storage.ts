import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { bundledMediaPath, isBundledMediaKey } from './bundled-media';
import { env } from './env';

export interface StorageRuntimeSettings {
  STORAGE_DRIVER?: string;
  STORAGE_DIR?: string;
  S3_ENDPOINT?: string;
  S3_BUCKET?: string;
  S3_REGION?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_PUBLIC_BASE_URL?: string;
  S3_FORCE_PATH_STYLE?: string;
  S3_PROXY_UPLOADS?: string;
  APP_URL?: string;
}

const STORAGE_SETTING_KEYS = [
  'STORAGE_DRIVER',
  'STORAGE_DIR',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_PUBLIC_BASE_URL',
  'S3_FORCE_PATH_STYLE',
  'S3_PROXY_UPLOADS',
  'APP_URL',
] as const;

type LiveSettingsFetcher = (
  keys: readonly string[],
) => Promise<Record<string, string | undefined>>;

async function loadLiveStorageSettings(): Promise<StorageRuntimeSettings | null> {
  const fetcher = (
    globalThis as { __reeltorGetSettings__?: LiveSettingsFetcher }
  ).__reeltorGetSettings__;
  if (typeof fetcher !== 'function') return null;
  try {
    return (await fetcher(STORAGE_SETTING_KEYS)) as StorageRuntimeSettings;
  } catch {
    return null;
  }
}

export const DEFAULT_STORAGE_DIR = '/data/storage';
export const DEFAULT_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

const R2_PLACEHOLDERS = new Set([
  'missing-r2-account-id',
  'missing-r2-key-id',
  'missing-r2-secret',
]);

const FALLBACK_SIGNING_SECRET = 'reeltor-storage-dev-signing-secret';

export type StorageDriver = 'local' | 's3';
/** Backward-compatible alias for StorageDriver ('remote' === 's3'). */
export type R2Mode = 'local' | 'remote';

export interface R2ModeConfig {
  NODE_ENV?: string;
  R2_ALLOW_REMOTE_TESTS?: string;
  STORAGE_ALLOW_REMOTE_TESTS?: string;
  STORAGE_DRIVER?: string;
  S3_ENDPOINT?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}

function isRealValue(v: string | undefined): v is string {
  return Boolean(v && v.trim().length > 0 && !R2_PLACEHOLDERS.has(v.trim()));
}

function allowRemoteInTests(config: {
  R2_ALLOW_REMOTE_TESTS?: string;
  STORAGE_ALLOW_REMOTE_TESTS?: string;
}): boolean {
  return (
    config.R2_ALLOW_REMOTE_TESTS === '1' ||
    config.STORAGE_ALLOW_REMOTE_TESTS === '1'
  );
}

/**
 * Resolve storage driver (`local` vs `s3`).
 *
 * Defaults to `local` (zero external accounts required to boot).
 * - Explicit `STORAGE_DRIVER=local` always forces local filesystem storage.
 * - Explicit `STORAGE_DRIVER=s3` selects S3-compatible storage (unless blocked
 *   by test isolation without `R2_ALLOW_REMOTE_TESTS=1`).
 * - When `STORAGE_DRIVER` is unset, stays `local` unless real S3 or R2
 *   credentials are configured (preserving backward compatibility for existing
 *   R2 deployments while guaranteeing zero-account default boot).
 */
export function resolveStorageDriver(config: R2ModeConfig = {}): StorageDriver {
  const nodeEnv = config.NODE_ENV ?? process.env.NODE_ENV;
  if (nodeEnv === 'test' && !allowRemoteInTests(config)) {
    return 'local';
  }

  const explicit = config.STORAGE_DRIVER?.trim().toLowerCase();
  if (explicit === 'local') return 'local';
  if (explicit === 's3' || explicit === 'r2') return 's3';

  const hasS3 =
    isRealValue(config.S3_ACCESS_KEY_ID) &&
    isRealValue(config.S3_SECRET_ACCESS_KEY) &&
    (isRealValue(config.S3_ENDPOINT) || isRealValue(config.S3_BUCKET));
  if (hasS3) return 's3';

  const hasR2 =
    isRealValue(config.R2_ACCOUNT_ID) &&
    isRealValue(config.R2_ACCESS_KEY_ID) &&
    isRealValue(config.R2_SECRET_ACCESS_KEY);
  return hasR2 ? 's3' : 'local';
}

/**
 * Backward-compatible mode resolver returning `'local' | 'remote'`.
 */
export function resolveR2Mode(config: R2ModeConfig): R2Mode {
  return resolveStorageDriver(config) === 's3' ? 'remote' : 'local';
}

function currentRuntimeConfig(
  overrides?: StorageRuntimeSettings | null,
): R2ModeConfig {
  const envDriver = process.env.STORAGE_DRIVER ?? env.STORAGE_DRIVER;
  // settings-store defaults STORAGE_DRIVER to 'local'. If an operator has S3/R2
  // credentials in overrides or env without explicitly forcing 'local', allow
  // auto-detection when overrides.STORAGE_DRIVER is just the catalog default.
  const explicitOverrideDriver = overrides?.STORAGE_DRIVER?.trim().toLowerCase();
  const driverValue =
    explicitOverrideDriver === 's3' || explicitOverrideDriver === 'r2'
      ? explicitOverrideDriver
      : envDriver !== undefined
        ? // Live settings already resolve DB over env, so with an env driver
          // present a 'local' override is the operator's own choice in the UI.
          explicitOverrideDriver || envDriver
        : explicitOverrideDriver === 'local' &&
        !isRealValue(overrides?.S3_ACCESS_KEY_ID) &&
        !isRealValue(process.env.S3_ACCESS_KEY_ID ?? env.S3_ACCESS_KEY_ID) &&
        !isRealValue(process.env.R2_ACCESS_KEY_ID ?? env.R2_ACCESS_KEY_ID)
          ? 'local'
          : undefined;
  return {
    NODE_ENV: process.env.NODE_ENV,
    R2_ALLOW_REMOTE_TESTS: process.env.R2_ALLOW_REMOTE_TESTS,
    STORAGE_ALLOW_REMOTE_TESTS: process.env.STORAGE_ALLOW_REMOTE_TESTS,
    STORAGE_DRIVER: driverValue,
    S3_ENDPOINT:
      overrides?.S3_ENDPOINT ?? process.env.S3_ENDPOINT ?? env.S3_ENDPOINT,
    S3_BUCKET: overrides?.S3_BUCKET ?? process.env.S3_BUCKET ?? env.S3_BUCKET,
    S3_ACCESS_KEY_ID:
      overrides?.S3_ACCESS_KEY_ID ??
      process.env.S3_ACCESS_KEY_ID ??
      env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY:
      overrides?.S3_SECRET_ACCESS_KEY ??
      process.env.S3_SECRET_ACCESS_KEY ??
      env.S3_SECRET_ACCESS_KEY,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID ?? env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID ?? env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY:
      process.env.R2_SECRET_ACCESS_KEY ?? env.R2_SECRET_ACCESS_KEY,
  };
}

export function getStorageDriver(
  overrides?: StorageRuntimeSettings | null,
): StorageDriver {
  return resolveStorageDriver(currentRuntimeConfig(overrides));
}

function r2Mode(overrides?: StorageRuntimeSettings | null): R2Mode {
  return getStorageDriver(overrides) === 's3' ? 'remote' : 'local';
}

// Resolve repo root from packages/storage-notify/src/storage.ts (3 levels deep).
const __storageFile = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(__storageFile), '..', '..', '..');
const DEV_FALLBACK_STORAGE_ROOT = resolve(REPO_ROOT, '.local-r2');

/**
 * The web app runs from apps/web and the worker from apps/worker, so in a
 * local checkout a relative STORAGE_DIR must resolve against the repository
 * root. Otherwise each process would silently use its own folder.
 */
function resolveConfiguredStorageDir(dir: string): string {
  return existsSync(resolve(REPO_ROOT, 'pnpm-workspace.yaml'))
    ? resolve(REPO_ROOT, dir)
    : resolve(dir);
}

/**
 * Resolve the local filesystem root directory for `STORAGE_DRIVER=local`.
 * - Honors `STORAGE_DIR` whenever explicitly set.
 * - Defaults to `/data/storage` in production when it exists (the shared volume
 *   in both images).
 * - Otherwise uses `<repo>/.local-r2`, so a checkout works without root access
 *   and web (`next start`) and worker always share one folder.
 */
export function getStorageDir(
  overrides?: StorageRuntimeSettings | null,
): string {
  const envConfigured =
    process.env.STORAGE_DIR?.trim() || env.STORAGE_DIR?.trim();
  const liveConfigured = overrides?.STORAGE_DIR?.trim();
  // The settings store reports the default when nobody chose a folder.
  if (liveConfigured && (liveConfigured !== DEFAULT_STORAGE_DIR || envConfigured)) {
    return resolveConfiguredStorageDir(liveConfigured);
  }
  if (envConfigured) return resolveConfiguredStorageDir(envConfigured);
  if (process.env.NODE_ENV === 'production' && existsSync(DEFAULT_STORAGE_DIR)) {
    return DEFAULT_STORAGE_DIR;
  }
  return DEV_FALLBACK_STORAGE_ROOT;
}

export function isSafeR2Key(key: string): boolean {
  if (typeof key !== 'string') return false;
  const normalized = key.replace(/^\/+/, '');
  if (!normalized || normalized === '.') return false;
  if (normalized.includes('\\') || normalized.includes('\0')) return false;
  const segments = normalized.split('/');
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

export function normalizeStorageKey(key: string): string {
  const normalized = key.replace(/^\/+/, '');
  if (!isSafeR2Key(normalized)) {
    throw new Error('Unsafe R2 key');
  }
  return normalized;
}

function assertSafeR2Key(key: string): void {
  if (!isSafeR2Key(key)) {
    throw new Error('Unsafe R2 key');
  }
}

function localPathFor(
  key: string,
  overrides?: StorageRuntimeSettings | null,
): { root: string; path: string; normalized: string } {
  const root = getStorageDir(overrides);
  const normalized = normalizeStorageKey(key);
  const path = resolve(root, normalized);
  const rel = relative(root, path);
  if (
    !rel ||
    rel === '' ||
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    rel.includes('\0')
  ) {
    throw new Error('Unsafe R2 key');
  }
  return { root, path, normalized };
}

function isWithinRealRoot(realRoot: string, candidate: string): boolean {
  if (candidate === realRoot) return true;
  const rel = relative(realRoot, candidate);
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Verify that neither the target file nor any ancestor directory under `root`
 * is a symlink, and that the canonical `realpath` remains strictly within
 * `realpath(root)`. Prevents symlink-escape reads, writes, or deletes outside
 * `STORAGE_DIR`.
 */
async function assertSafeLocalPath(
  root: string,
  normalizedKey: string,
  opts: { allowMissingLeaf?: boolean } = {},
): Promise<string> {
  const target = resolve(root, normalizedKey);
  const lexicalRel = relative(root, target);
  if (
    !lexicalRel ||
    lexicalRel.startsWith('..') ||
    isAbsolute(lexicalRel) ||
    lexicalRel.includes('\0')
  ) {
    throw new Error('Unsafe R2 key');
  }

  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' && opts.allowMissingLeaf) {
      realRoot = resolve(root);
    } else {
      throw err;
    }
  }

  const segments = normalizedKey.split('/');
  let current = root;
  let deepestExisting: string | null = null;
  for (let i = 0; i < segments.length; i++) {
    current = resolve(current, segments[i]!);
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink()) {
        throw new Error('Unsafe R2 key: symlink detected');
      }
      deepestExisting = current;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        if (!opts.allowMissingLeaf) {
          throw err;
        }
        break;
      }
      throw err;
    }
  }

  if (deepestExisting) {
    const resolvedExisting = await realpath(deepestExisting);
    if (!isWithinRealRoot(realRoot, resolvedExisting)) {
      throw new Error('Unsafe R2 key: symlink escape');
    }
    if (deepestExisting === target && resolvedExisting === realRoot) {
      throw new Error('Unsafe R2 key');
    }
  }

  // Also ensure the canonical target path constructed from realRoot stays inside realRoot.
  const canonicalTarget = resolve(realRoot, normalizedKey);
  if (!isWithinRealRoot(realRoot, canonicalTarget) || canonicalTarget === realRoot) {
    throw new Error('Unsafe R2 key: path escape');
  }
  return target;
}

async function assertSidecarNotSymlink(sidecarPath: string): Promise<void> {
  try {
    const st = await lstat(sidecarPath);
    if (st.isSymbolicLink()) {
      throw new Error('Unsafe R2 key: sidecar symlink detected');
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return;
    throw err;
  }
}

/**
 * Same-directory temp file (so `rename` stays atomic) with a short name:
 * appending a UUID to an already long filename exceeds NAME_MAX (255 bytes).
 */
function tmpPathFor(target: string): string {
  return resolve(dirname(target), `.${randomUUID()}.tmp`);
}

function sidecarPathFor(objectPath: string): string {
  return `${objectPath}.meta.json`;
}

interface LocalSidecarMeta {
  sha256: string;
  sizeBytes: number;
  contentType: string | null;
  updatedAt: string;
}

async function writeSidecar(
  objectPath: string,
  meta: LocalSidecarMeta,
): Promise<void> {
  const target = sidecarPathFor(objectPath);
  const tmp = tmpPathFor(target);
  try {
    await assertSidecarNotSymlink(target);
    await writeFile(tmp, JSON.stringify(meta), 'utf8');
    await rename(tmp, target);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

async function readSidecar(objectPath: string): Promise<LocalSidecarMeta | null> {
  try {
    const sidecarPath = sidecarPathFor(objectPath);
    await assertSidecarNotSymlink(sidecarPath);
    const raw = await readFile(sidecarPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LocalSidecarMeta>;
    if (
      typeof parsed.sha256 === 'string' &&
      parsed.sha256.length > 0 &&
      typeof parsed.sizeBytes === 'number' &&
      Number.isFinite(parsed.sizeBytes)
    ) {
      return {
        sha256: parsed.sha256,
        sizeBytes: parsed.sizeBytes,
        contentType:
          typeof parsed.contentType === 'string' ? parsed.contentType : null,
        updatedAt:
          typeof parsed.updatedAt === 'string'
            ? parsed.updatedAt
            : new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function streamSha256(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

// ──────────────────────────────────────────────────────────────────────────
// S3 / R2 endpoint resolution & private-host proxy auto-detection
// ──────────────────────────────────────────────────────────────────────────

function isRfc1918Ipv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n === undefined || n < 0 || n > 255)) {
    return false;
  }
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b! >= 16 && b! <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * True when an S3 endpoint targets an internal/private host that browsers
 * cannot reach directly (Docker service names like `minio`, `localhost`,
 * `127.0.0.1`, `*.internal`, `*.railway.internal`, `*.local`, RFC1918 IPs).
 * When true, `S3_PROXY_UPLOADS` auto-enables so Railway/Render/Docker private
 * MinIO works with zero public bucket domain or CORS configuration.
 */
export function isPrivateS3Endpoint(endpoint: string | undefined | null): boolean {
  const raw = endpoint?.trim();
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (
    host === 'minio' ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.internal') ||
    host.endsWith('.railway.internal') ||
    host.endsWith('.local') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  if (isRfc1918Ipv4(host)) return true;
  // Single-label Docker/PaaS internal service name (e.g., `minio`, `garage`, `s3`)
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

function parseBoolEnv(raw: string | undefined): boolean | null {
  if (raw === undefined) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return null;
}

export interface ResolvedS3Config {
  endpoint: string | undefined;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string | undefined;
  forcePathStyle: boolean;
  proxyUploads: boolean;
}

export function resolveS3Config(
  overrides?: StorageRuntimeSettings | null,
): ResolvedS3Config {
  const explicitEndpoint =
    overrides?.S3_ENDPOINT?.trim() ||
    process.env.S3_ENDPOINT?.trim() ||
    env.S3_ENDPOINT?.trim() ||
    process.env.R2_ENDPOINT?.trim() ||
    env.R2_ENDPOINT?.trim() ||
    undefined;
  const accountId = process.env.R2_ACCOUNT_ID ?? env.R2_ACCOUNT_ID;
  const endpoint =
    explicitEndpoint ??
    (isRealValue(accountId)
      ? `https://${accountId}.r2.cloudflarestorage.com`
      : undefined);

  const bucket =
    overrides?.S3_BUCKET?.trim() ||
    process.env.S3_BUCKET?.trim() ||
    env.S3_BUCKET?.trim() ||
    process.env.R2_BUCKET?.trim() ||
    env.R2_BUCKET?.trim() ||
    'reeltor';

  const region =
    overrides?.S3_REGION?.trim() ||
    process.env.S3_REGION?.trim() ||
    env.S3_REGION?.trim() ||
    'auto';

  const accessKeyId =
    overrides?.S3_ACCESS_KEY_ID?.trim() ||
    process.env.S3_ACCESS_KEY_ID?.trim() ||
    env.S3_ACCESS_KEY_ID?.trim() ||
    process.env.R2_ACCESS_KEY_ID?.trim() ||
    env.R2_ACCESS_KEY_ID?.trim() ||
    'missing-r2-key-id';

  const secretAccessKey =
    overrides?.S3_SECRET_ACCESS_KEY?.trim() ||
    process.env.S3_SECRET_ACCESS_KEY?.trim() ||
    env.S3_SECRET_ACCESS_KEY?.trim() ||
    process.env.R2_SECRET_ACCESS_KEY?.trim() ||
    env.R2_SECRET_ACCESS_KEY?.trim() ||
    'missing-r2-secret';

  const publicBaseUrl =
    overrides?.S3_PUBLIC_BASE_URL?.trim() ||
    process.env.S3_PUBLIC_BASE_URL?.trim() ||
    env.S3_PUBLIC_BASE_URL?.trim() ||
    process.env.R2_PUBLIC_BASE_URL?.trim() ||
    env.R2_PUBLIC_BASE_URL?.trim() ||
    undefined;

  const explicitForcePathStyle = parseBoolEnv(
    overrides?.S3_FORCE_PATH_STYLE !== undefined &&
      overrides.S3_FORCE_PATH_STYLE !== 'false'
      ? overrides.S3_FORCE_PATH_STYLE
      : (process.env.S3_FORCE_PATH_STYLE ?? env.S3_FORCE_PATH_STYLE),
  );
  // Note: settings-store defaults S3_FORCE_PATH_STYLE to 'false'. When an
  // explicit S3 endpoint (e.g. MinIO/Garage) is set and neither DB nor env
  // explicitly opted out, keep path-style auto-enabled unless explicitly set.
  const forcePathStyle =
    explicitForcePathStyle ?? Boolean(explicitEndpoint);

  const rawEnvProxy = process.env.S3_PROXY_UPLOADS ?? env.S3_PROXY_UPLOADS;
  const rawProxy =
    overrides?.S3_PROXY_UPLOADS !== undefined &&
    overrides.S3_PROXY_UPLOADS !== 'false'
      ? overrides.S3_PROXY_UPLOADS
      : rawEnvProxy;
  const explicitProxyUploads = parseBoolEnv(rawProxy);
  const proxyUploads =
    explicitProxyUploads ?? isPrivateS3Endpoint(endpoint);

  return {
    endpoint,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl,
    forcePathStyle,
    proxyUploads,
  };
}

/**
 * True when browser uploads should be proxied through `/api/uploads/[token]`
 * instead of direct S3 presigned PUT URLs. Always true in `local` mode, and
 * auto-enabled in `s3` mode when `S3_PROXY_UPLOADS=true` or when `S3_ENDPOINT`
 * targets an internal/private host.
 */
export function shouldProxyUploads(
  overrides?: StorageRuntimeSettings | null,
): boolean {
  if (getStorageDriver(overrides) === 'local') return true;
  return resolveS3Config(overrides).proxyUploads;
}

// Bounded HTTP timeouts for the S3/R2 client.
function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
const R2_CONNECTION_TIMEOUT_MS = positiveIntEnv(
  'R2_CONNECTION_TIMEOUT_MS',
  5_000,
);
const R2_REQUEST_TIMEOUT_MS = positiveIntEnv('R2_REQUEST_TIMEOUT_MS', 30_000);

let cachedClient: S3Client | null = null;
let cachedClientFingerprint: string | null = null;

export function __resetStorageClientForTests(): void {
  cachedClient = null;
  cachedClientFingerprint = null;
}

/**
 * Lazily construct (and cache) the S3/R2 client. Exported so bounded
 * requestHandler timeouts can be asserted without live credentials.
 */
export function client(overrides?: StorageRuntimeSettings | null): S3Client {
  const cfg = resolveS3Config(overrides);
  const secretHash = createHash('sha256')
    .update(cfg.secretAccessKey)
    .digest('hex')
    .slice(0, 16);
  const fingerprint = `${cfg.endpoint ?? ''}|${cfg.region}|${cfg.accessKeyId}|${secretHash}|${cfg.forcePathStyle}`;
  if (cachedClient && cachedClientFingerprint === fingerprint) {
    return cachedClient;
  }
  cachedClient = new S3Client({
    region: cfg.region,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    forcePathStyle: cfg.forcePathStyle,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    requestHandler: new NodeHttpHandler({
      connectionTimeout: R2_CONNECTION_TIMEOUT_MS,
      requestTimeout: R2_REQUEST_TIMEOUT_MS,
    }),
  });
  cachedClientFingerprint = fingerprint;
  return cachedClient;
}

// ──────────────────────────────────────────────────────────────────────────
// HMAC-signed upload tokens & private media URLs
// ──────────────────────────────────────────────────────────────────────────

function storageSigningSecret(): string {
  const explicit =
    process.env.STORAGE_SIGNING_SECRET?.trim() ||
    env.STORAGE_SIGNING_SECRET?.trim();
  if (explicit && explicit !== 'placeholder') return explicit;
  const authSecret = process.env.AUTH_SECRET?.trim();
  if (authSecret && authSecret !== 'placeholder') return authSecret;
  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.NEXT_PHASE
  ) {
    throw new Error(
      'STORAGE_SIGNING_SECRET or AUTH_SECRET must be configured in production.',
    );
  }
  return FALLBACK_SIGNING_SECRET;
}

function b64urlEncode(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(str: string): Buffer {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function hmacSign(domain: string, data: string): Buffer {
  const derivedKey = createHmac('sha256', storageSigningSecret())
    .update(domain)
    .digest();
  return createHmac('sha256', derivedKey).update(data).digest();
}

function safeEqualSig(givenB64: string, expectedBuf: Buffer): boolean {
  if (!givenB64) return false;
  let givenBuf: Buffer;
  try {
    givenBuf = b64urlDecode(givenB64);
  } catch {
    return false;
  }
  if (givenBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(givenBuf, expectedBuf);
}

export interface UploadTokenPayload {
  key: string;
  contentType: string;
  maxBytes: number;
  intentToken?: string;
  /** Unix timestamp (seconds) after which this upload token is invalid. */
  exp: number;
}

export interface SignUploadTokenInput {
  key: string;
  contentType: string;
  maxBytes: number;
  intentToken?: string;
  expiresSeconds?: number;
  exp?: number;
}

/**
 * Mint an HMAC-SHA256 signed upload token for `PUT /api/uploads/[token]`.
 */
export function signUploadToken(
  input: SignUploadTokenInput,
  nowMs = Date.now(),
): string {
  const key = normalizeStorageKey(input.key);
  const exp =
    input.exp ??
    Math.floor(nowMs / 1000) + Math.max(1, input.expiresSeconds ?? 600);
  const payload: UploadTokenPayload = {
    key,
    contentType: input.contentType,
    maxBytes: input.maxBytes,
    ...(input.intentToken ? { intentToken: input.intentToken } : {}),
    exp,
  };
  const payloadB64 = b64urlEncode(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sigB64 = b64urlEncode(hmacSign('reeltor:upload-token:v1', payloadB64));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verify an HMAC-signed upload token. Returns null if malformed, tampered,
 * unsafe key, or expired.
 */
export function verifyUploadToken(
  token: string | null | undefined,
  nowMs = Date.now(),
): UploadTokenPayload | null {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  if (!safeEqualSig(sigB64, hmacSign('reeltor:upload-token:v1', payloadB64))) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(b64urlDecode(payloadB64).toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Partial<UploadTokenPayload>;
  if (
    typeof p.key !== 'string' ||
    !isSafeR2Key(p.key) ||
    typeof p.contentType !== 'string' ||
    p.contentType.length === 0 ||
    typeof p.maxBytes !== 'number' ||
    !Number.isFinite(p.maxBytes) ||
    p.maxBytes < 0 ||
    typeof p.exp !== 'number' ||
    !Number.isFinite(p.exp)
  ) {
    return null;
  }
  if (Math.floor(nowMs / 1000) > p.exp) {
    return null;
  }
  return {
    key: normalizeStorageKey(p.key),
    contentType: p.contentType,
    maxBytes: p.maxBytes,
    ...(typeof p.intentToken === 'string' && p.intentToken.length > 0
      ? { intentToken: p.intentToken }
      : {}),
    exp: p.exp,
  };
}

/**
 * Prefixes that MUST carry a valid HMAC signature when served via `/api/media/*`:
 * - `wa-media/`
 * - `voice-samples/`
 * - `users/<id>/marketing/`
 */
export function isPrivateMediaKey(key: string): boolean {
  // Case-insensitive: on macOS/Windows volumes `WA-MEDIA/x` opens `wa-media/x`.
  const normalized = key.replace(/^\/+/, '').toLowerCase();
  return (
    normalized.startsWith('wa-media/') ||
    normalized.startsWith('voice-samples/') ||
    /^users\/[^/]+\/marketing\//.test(normalized)
  );
}

function encodeKeyPath(key: string): string {
  return normalizeStorageKey(key)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
}

/**
 * Build a same-origin `/api/media/<key>?exp=...&sig=...` URL signed with HMAC-SHA256.
 */
export function signPrivateMediaUrl(
  key: string,
  expiresSeconds = 3600,
  nowMs = Date.now(),
): string {
  const normalized = normalizeStorageKey(key);
  const exp = Math.floor(nowMs / 1000) + Math.max(1, expiresSeconds);
  const sig = b64urlEncode(
    hmacSign('reeltor:private-media:v1', `${normalized}\n${exp}`),
  );
  return `/api/media/${encodeKeyPath(normalized)}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

/**
 * Verify `exp` and `sig` query parameters for a private `/api/media/<key>` request.
 */
export function verifyPrivateMediaSignature(
  key: string,
  expRaw: string | null | undefined,
  sigRaw: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!isSafeR2Key(key)) return false;
  if (!expRaw || !sigRaw) return false;
  if (!/^\d+$/.test(expRaw)) return false;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp)) return false;
  if (Math.floor(nowMs / 1000) > exp) return false;
  const normalized = normalizeStorageKey(key);
  const expected = hmacSign(
    'reeltor:private-media:v1',
    `${normalized}\n${exp}`,
  );
  return safeEqualSig(sigRaw, expected);
}

// ──────────────────────────────────────────────────────────────────────────
// Errors & metadata types
// ──────────────────────────────────────────────────────────────────────────

export class PayloadTooLargeError extends Error {
  readonly code = 'PAYLOAD_TOO_LARGE';
  constructor(
    public readonly maxBytes: number,
    public readonly receivedBytes: number,
  ) {
    super(
      `Upload exceeded maxBytes (${receivedBytes} > ${maxBytes})`,
    );
    this.name = 'PayloadTooLargeError';
  }
}

export interface HeadObjectResult {
  sizeBytes: number;
  contentType: string | null;
  /** S3/R2 ETag, or local SHA-256 hex digest. */
  checksum: string | null;
  lastModified: Date | null;
}

export interface ByteRange {
  start: number;
  end: number;
}

export interface ObjectStreamResult {
  stream: Readable;
  sizeBytes: number;
  contentType: string | null;
  checksum: string | null;
  lastModified: Date | null;
  range?: {
    start: number;
    end: number;
    total: number;
  };
}

export interface PutObjectStreamResult {
  sizeBytes: number;
  sha256: string;
}

export function guessContentTypeFromKey(key: string): string | null {
  const lower = key.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.json')) return 'application/json';
  return null;
}

// ──────────────────────────────────────────────────────────────────────────
// Object I/O primitives
// ──────────────────────────────────────────────────────────────────────────

export async function putObject(
  key: string,
  body: Buffer | Uint8Array,
  contentType: string,
): Promise<void> {
  assertSafeR2Key(key);
  const live = await loadLiveStorageSettings();
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (r2Mode(live) === 'local') {
    const { root, normalized } = localPathFor(key, live);
    const path = await assertSafeLocalPath(root, normalized, {
      allowMissingLeaf: true,
    });
    await mkdir(dirname(path), { recursive: true });
    await assertSafeLocalPath(root, normalized, { allowMissingLeaf: true });
    const tmp = tmpPathFor(path);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    try {
      await writeFile(tmp, buf);
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    await writeSidecar(path, {
      sha256,
      sizeBytes: buf.length,
      contentType,
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  const cfg = resolveS3Config(live);
  await client(live).send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: normalizeStorageKey(key),
      Body: buf,
      ContentType: contentType,
    }),
  );
}

export async function putFile(
  key: string,
  filePath: string,
  contentType: string,
): Promise<void> {
  assertSafeR2Key(key);
  const live = await loadLiveStorageSettings();
  const s = await stat(filePath);
  if (r2Mode(live) === 'local') {
    await putObjectStream(
      key,
      createReadStream(filePath),
      contentType,
      Math.max(s.size, DEFAULT_MAX_UPLOAD_BYTES),
    );
    return;
  }
  const cfg = resolveS3Config(live);
  await client(live).send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: normalizeStorageKey(key),
      Body: createReadStream(filePath),
      ContentType: contentType,
      ContentLength: s.size,
    }),
  );
}

function toAsyncChunks(
  stream: Readable | ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  if (stream instanceof Readable) {
    return stream as AsyncIterable<Uint8Array>;
  }
  // Web ReadableStream
  return {
    async *[Symbol.asyncIterator]() {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}

/**
 * Stream an incoming upload into local storage (atomic `.tmp` + `rename` +
 * `.meta.json` sidecar) or into S3/MinIO, strictly enforcing `maxBytes` and
 * aborting immediately with `PayloadTooLargeError` if exceeded.
 */
export async function putObjectStream(
  key: string,
  stream: Readable | ReadableStream<Uint8Array>,
  contentType: string,
  maxBytes: number,
): Promise<PutObjectStreamResult> {
  assertSafeR2Key(key);
  const normalizedKey = normalizeStorageKey(key);
  const live = await loadLiveStorageSettings();

  if (r2Mode(live) === 'local') {
    const { root } = localPathFor(normalizedKey, live);
    const targetPath = await assertSafeLocalPath(root, normalizedKey, {
      allowMissingLeaf: true,
    });
    await mkdir(dirname(targetPath), { recursive: true });
    await assertSafeLocalPath(root, normalizedKey, { allowMissingLeaf: true });
    const tmpPath = tmpPathFor(targetPath);
    const out = createWriteStream(tmpPath);
    const hash = createHash('sha256');
    let total = 0;

    try {
      // pipeline() owns the error handling of every stream: a disk failure
      // (ENOSPC, EACCES) rejects here instead of crashing the process as an
      // unhandled 'error' event or waiting forever for 'drain'.
      await pipeline(
        toAsyncChunks(stream),
        async function* (source: AsyncIterable<Uint8Array>) {
          for await (const rawChunk of source) {
            const buf = Buffer.isBuffer(rawChunk)
              ? rawChunk
              : Buffer.from(rawChunk);
            total += buf.length;
            if (total > maxBytes) {
              throw new PayloadTooLargeError(maxBytes, total);
            }
            hash.update(buf);
            yield buf;
          }
        },
        out,
      );
      const sha256 = hash.digest('hex');
      await rename(tmpPath, targetPath);
      await writeSidecar(targetPath, {
        sha256,
        sizeBytes: total,
        contentType,
        updatedAt: new Date().toISOString(),
      });
      return { sizeBytes: total, sha256 };
    } catch (err) {
      // The file can still be opening when we abort early: wait for the close so
      // the rm below cannot run before the file exists.
      if (!out.closed) {
        await new Promise<void>((res) => {
          out.once('close', () => res());
          out.destroy();
        });
      }
      await rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  // S3 / private MinIO streaming proxy: enforce maxBytes chunk-by-chunk before
  // transmitting so oversized uploads abort immediately with 413.
  const chunks: Buffer[] = [];
  const hash = createHash('sha256');
  let total = 0;
  for await (const rawChunk of toAsyncChunks(stream)) {
    const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError(maxBytes, total);
    }
    hash.update(buf);
    chunks.push(buf);
  }
  const body = Buffer.concat(chunks, total);
  const sha256 = hash.digest('hex');
  const cfg = resolveS3Config(live);
  await client(live).send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: normalizedKey,
      Body: body,
      ContentType: contentType,
      ContentLength: body.length,
    }),
  );
  return { sizeBytes: total, sha256 };
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  assertSafeR2Key(key);
  const bundled = bundledMediaPath(normalizeStorageKey(key));
  if (bundled) return readFile(bundled);
  const live = await loadLiveStorageSettings();
  if (r2Mode(live) === 'local') {
    const { root, normalized } = localPathFor(key, live);
    const safePath = await assertSafeLocalPath(root, normalized);
    return readFile(safePath);
  }
  const cfg = resolveS3Config(live);
  const res = await client(live).send(
    new GetObjectCommand({ Bucket: cfg.bucket, Key: normalizeStorageKey(key) }),
  );
  if (!res.Body) throw new Error('empty body from S3');
  const chunks: Buffer[] = [];
  for await (const chunk of res.Body as AsyncIterable<Buffer | Uint8Array>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Open a readable stream for an object, optionally scoped to an inclusive
 * HTTP byte range `{ start, end }`. Works for both `local` and `s3` drivers
 * without loading full video files into RAM.
 */
export async function getObjectStream(
  key: string,
  range?: ByteRange,
): Promise<ObjectStreamResult | null> {
  if (!isSafeR2Key(key)) return null;
  const normalizedKey = normalizeStorageKey(key);
  const bundled = bundledMediaPath(normalizedKey);
  if (bundled) {
    const s = await stat(bundled);
    return {
      stream: createReadStream(bundled, range),
      sizeBytes: range ? range.end - range.start + 1 : s.size,
      contentType: guessContentTypeFromKey(normalizedKey),
      checksum: null,
      lastModified: s.mtime,
      ...(range ? { range: { ...range, total: s.size } } : {}),
    };
  }
  const live = await loadLiveStorageSettings();

  if (r2Mode(live) === 'local') {
    const { root } = localPathFor(normalizedKey, live);
    let path: string;
    let s;
    try {
      path = await assertSafeLocalPath(root, normalizedKey);
      s = await lstat(path);
    } catch {
      return null;
    }
    if (!s.isFile() || s.isSymbolicLink()) return null;

    const sidecar = await readSidecar(path);
    const contentType =
      sidecar?.contentType ?? guessContentTypeFromKey(normalizedKey);
    const checksum =
      sidecar && sidecar.sizeBytes === s.size ? sidecar.sha256 : null;

    if (range) {
      const stream = createReadStream(path, {
        start: range.start,
        end: range.end,
      });
      return {
        stream,
        sizeBytes: range.end - range.start + 1,
        contentType,
        checksum,
        lastModified: s.mtime,
        range: {
          start: range.start,
          end: range.end,
          total: s.size,
        },
      };
    }

    return {
      stream: createReadStream(path),
      sizeBytes: s.size,
      contentType,
      checksum,
      lastModified: s.mtime,
    };
  }

  const cfg = resolveS3Config(live);
  try {
    const res = await client(live).send(
      new GetObjectCommand({
        Bucket: cfg.bucket,
        Key: normalizedKey,
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }),
    );
    if (!res.Body) return null;
    const nodeStream =
      res.Body instanceof Readable
        ? res.Body
        : Readable.from(res.Body as unknown as AsyncIterable<Uint8Array>);
    const etag =
      typeof res.ETag === 'string' ? res.ETag.replaceAll('"', '') : null;

    let parsedRange: ObjectStreamResult['range'];
    if (range && typeof res.ContentRange === 'string') {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.ContentRange);
      if (m) {
        parsedRange = {
          start: Number(m[1]),
          end: Number(m[2]),
          total: Number(m[3]),
        };
      }
    }

    return {
      stream: nodeStream,
      sizeBytes: res.ContentLength ?? 0,
      contentType: res.ContentType ?? guessContentTypeFromKey(normalizedKey),
      checksum: etag,
      lastModified: res.LastModified ?? null,
      ...(parsedRange ? { range: parsedRange } : {}),
    };
  } catch {
    return null;
  }
}

export async function objectExists(key: string): Promise<boolean> {
  if (!isSafeR2Key(key)) return false;
  const live = await loadLiveStorageSettings();
  if (r2Mode(live) === 'local') {
    try {
      const { root, normalized } = localPathFor(key, live);
      const path = await assertSafeLocalPath(root, normalized);
      const s = await lstat(path);
      return s.isFile() && !s.isSymbolicLink();
    } catch {
      return false;
    }
  }
  const cfg = resolveS3Config(live);
  try {
    await client(live).send(
      new HeadObjectCommand({
        Bucket: cfg.bucket,
        Key: normalizeStorageKey(key),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * True only when storage says the object does not exist. A timeout, an outage or
 * a refusal is no such answer, unlike a null from `headObject`.
 */
export async function isObjectMissing(key: string): Promise<boolean> {
  if (!isSafeR2Key(key)) return true;
  const normalizedKey = normalizeStorageKey(key);
  if (bundledMediaPath(normalizedKey)) return false;
  const live = await loadLiveStorageSettings();
  try {
    if (r2Mode(live) === 'local') {
      const { root } = localPathFor(normalizedKey, live);
      await lstat(await assertSafeLocalPath(root, normalizedKey));
    } else {
      await client(live).send(
        new HeadObjectCommand({ Bucket: resolveS3Config(live).bucket, Key: normalizedKey }),
      );
    }
    return false;
  } catch (err) {
    const e = err as { code?: string; $metadata?: { httpStatusCode?: number } };
    return e.code === 'ENOENT' || e.$metadata?.httpStatusCode === 404;
  }
}

/**
 * Head the object and return size, content type, checksum, and last modified.
 *
 * Local mode OOM fix: reads `.meta.json` sidecar written during upload/put,
 * and falls back to streaming SHA-256 via `createReadStream()` if the sidecar
 * is absent or stale — NEVER calls `readFile()` on full video files.
 */
export async function headObject(key: string): Promise<HeadObjectResult | null> {
  if (!isSafeR2Key(key)) return null;
  const normalizedKey = normalizeStorageKey(key);
  const bundled = bundledMediaPath(normalizedKey);
  if (bundled) {
    const s = await stat(bundled);
    return {
      sizeBytes: s.size,
      contentType: guessContentTypeFromKey(normalizedKey),
      checksum: null,
      lastModified: s.mtime,
    };
  }
  const live = await loadLiveStorageSettings();

  if (r2Mode(live) === 'local') {
    try {
      const { root } = localPathFor(normalizedKey, live);
      const path = await assertSafeLocalPath(root, normalizedKey);
      const s = await lstat(path);
      if (!s.isFile() || s.isSymbolicLink()) return null;

      const sidecar = await readSidecar(path);
      if (sidecar && sidecar.sizeBytes === s.size) {
        return {
          sizeBytes: s.size,
          contentType:
            sidecar.contentType ?? guessContentTypeFromKey(normalizedKey),
          checksum: sidecar.sha256,
          lastModified: s.mtime,
        };
      }

      // Sidecar missing or stale — hash via constant-memory stream, never readFile().
      const checksum = await streamSha256(path);
      const contentType = guessContentTypeFromKey(normalizedKey);
      await writeSidecar(path, {
        sha256: checksum,
        sizeBytes: s.size,
        contentType,
        updatedAt: new Date().toISOString(),
      });
      return {
        sizeBytes: s.size,
        contentType,
        checksum,
        lastModified: s.mtime,
      };
    } catch {
      return null;
    }
  }

  const cfg = resolveS3Config(live);
  try {
    const res = await client(live).send(
      new HeadObjectCommand({ Bucket: cfg.bucket, Key: normalizedKey }),
    );
    if (typeof res.ContentLength !== 'number') return null;
    const etag =
      typeof res.ETag === 'string' ? res.ETag.replaceAll('"', '') : null;
    return {
      sizeBytes: res.ContentLength,
      contentType: res.ContentType ?? guessContentTypeFromKey(normalizedKey),
      checksum: etag,
      lastModified: res.LastModified ?? null,
    };
  } catch {
    return null;
  }
}

export async function getObjectSize(key: string): Promise<number | null> {
  if (!isSafeR2Key(key)) return null;
  const live = await loadLiveStorageSettings();
  if (r2Mode(live) === 'local') {
    try {
      const { root, normalized } = localPathFor(key, live);
      const path = await assertSafeLocalPath(root, normalized);
      const s = await lstat(path);
      return s.isFile() && !s.isSymbolicLink() ? s.size : null;
    } catch {
      return null;
    }
  }
  const meta = await headObject(key);
  return meta?.sizeBytes ?? null;
}

export async function deleteObject(
  key: string | null | undefined,
): Promise<void> {
  if (!key) return;
  assertSafeR2Key(key);
  const live = await loadLiveStorageSettings();
  if (r2Mode(live) === 'local') {
    const { root, normalized } = localPathFor(key, live);
    const path = await assertSafeLocalPath(root, normalized, {
      allowMissingLeaf: true,
    });
    await rm(path, { force: true });
    await rm(sidecarPathFor(path), { force: true });
    return;
  }
  const cfg = resolveS3Config(live);
  await client(live).send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: normalizeStorageKey(key),
    }),
  );
}

export async function deleteObjects(
  keys: Array<string | null | undefined>,
): Promise<{ failed: string[] }> {
  const failed: string[] = [];
  for (const key of keys) {
    if (!key) continue;
    try {
      await deleteObject(key);
    } catch {
      failed.push(key);
    }
  }
  return { failed };
}

// ──────────────────────────────────────────────────────────────────────────
// Presign / URL helpers
// ──────────────────────────────────────────────────────────────────────────

function resolvePublicHttpsAppOrigin(
  overrides?: StorageRuntimeSettings | null,
): string | null {
  const raw =
    overrides?.APP_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    env.APP_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    if (isPrivateS3Endpoint(parsed.origin)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export async function presignDownload(
  key: string,
  expiresSeconds = 3600,
): Promise<string> {
  const normalized = normalizeStorageKey(key);
  if (isBundledMediaKey(normalized)) return `/api/media/${encodeKeyPath(normalized)}`;
  const live = await loadLiveStorageSettings();
  const cfg = resolveS3Config(live);
  if (r2Mode(live) === 'local' || cfg.proxyUploads) {
    if (isPrivateMediaKey(normalized)) {
      return signPrivateMediaUrl(normalized, expiresSeconds);
    }
    return `/api/media/${encodeKeyPath(normalized)}`;
  }
  return getSignedUrl(
    client(live),
    new GetObjectCommand({ Bucket: cfg.bucket, Key: normalized }),
    { expiresIn: expiresSeconds },
  );
}

export function publicAssetUrl(
  key: string,
  overrides?: StorageRuntimeSettings | null,
): string | null {
  const normalized = normalizeStorageKey(key);
  // Bundled samples are served by the app and never exist in a public bucket.
  if (isBundledMediaKey(normalized)) return null;
  const base = resolveS3Config(overrides).publicBaseUrl;
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/${encodeKeyPath(normalized)}`;
}

export async function publicDownload(
  key: string,
  expiresSeconds = 3600,
): Promise<string> {
  const live = await loadLiveStorageSettings();
  const direct = publicAssetUrl(key, live);
  if (direct) return direct;
  const url = await presignDownload(key, expiresSeconds);
  if (url.startsWith('/')) {
    const origin = resolvePublicHttpsAppOrigin(live);
    if (origin) return `${origin}${url}`;
  }
  return url;
}

/**
 * An address WhatsApp and Telegram can fetch themselves, or null. A configured
 * public address is the owner's choice (it may be http on a local network); any
 * other one must be https to be reachable.
 */
export async function channelMediaUrl(key: string): Promise<string | null> {
  const configured = publicAssetUrl(key, await loadLiveStorageSettings());
  if (configured) return configured;
  const url = await publicDownload(key);
  return url.startsWith('https://') ? url : null;
}

export interface PresignUploadOptions {
  intentToken?: string;
}

export async function presignUpload(
  key: string,
  contentType: string,
  expiresSeconds = 600,
  contentLength?: number,
  opts?: PresignUploadOptions,
): Promise<string> {
  const normalized = normalizeStorageKey(key);
  const live = await loadLiveStorageSettings();
  if (shouldProxyUploads(live)) {
    const token = signUploadToken({
      key: normalized,
      contentType,
      maxBytes:
        typeof contentLength === 'number' && contentLength >= 0
          ? contentLength
          : DEFAULT_MAX_UPLOAD_BYTES,
      intentToken: opts?.intentToken,
      expiresSeconds,
    });
    return `/api/uploads/${token}`;
  }
  const cfg = resolveS3Config(live);
  return getSignedUrl(
    client(live),
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: normalized,
      ContentType: contentType,
      ...(typeof contentLength === 'number' && contentLength >= 0
        ? { ContentLength: contentLength }
        : {}),
    }),
    { expiresIn: expiresSeconds },
  );
}
