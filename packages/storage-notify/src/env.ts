import { z } from 'zod';

const schema = z.object({
  OPENROUTER_API_KEY: z.string().default(''),
  // Unified storage config (defaults to zero-account local filesystem storage)
  STORAGE_DRIVER: z.enum(['local', 's3']).optional(),
  STORAGE_DIR: z.string().optional(),
  STORAGE_SIGNING_SECRET: z.string().optional(),
  // Generic S3-compatible env vars (MinIO, Garage, R2, B2, AWS S3, Hetzner)
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_BASE_URL: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.string().optional(),
  S3_PROXY_UPLOADS: z.string().optional(),
  // Backward-compatible Cloudflare R2 aliases
  R2_ENDPOINT: z.string().optional(),
  R2_ACCOUNT_ID: z.string().default('missing-r2-account-id'),
  R2_ACCESS_KEY_ID: z.string().default('missing-r2-key-id'),
  R2_SECRET_ACCESS_KEY: z.string().default('missing-r2-secret'),
  R2_BUCKET: z.string().default('reeltor'),
  R2_PUBLIC_BASE_URL: z.string().optional(),
  // Unified email transport config (defaults to zero-account stdout log)
  EMAIL_PROVIDER: z.enum(['log', 'smtp', 'resend']).optional(),
  EMAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: z.string().default('Realtor <noreply@localhost>'),
  SUPPORT_EMAIL: z.string().optional(),
  APP_URL: z.string().default('http://localhost:3000'),
  BUSINESS_POSTAL_ADDRESS: z.string().optional(),
});

const parsed = schema.parse(process.env);

/**
 * Validate an explicitly configured public asset base URL in production.
 * Unlike the old SaaS-only boot check, an UNSET public base URL is valid —
 * self-hosted deployments default to local storage or proxied private S3
 * served over same-origin `/api/media/*`.
 */
export function assertR2PublicBaseUrlForProduction(cfg: {
  NODE_ENV?: string;
  NEXT_PHASE?: string;
  R2_PUBLIC_BASE_URL?: string;
  S3_PUBLIC_BASE_URL?: string;
}): void {
  if (cfg.NODE_ENV !== 'production' || cfg.NEXT_PHASE) {
    return;
  }

  const value = (cfg.S3_PUBLIC_BASE_URL ?? cfg.R2_PUBLIC_BASE_URL)?.trim();
  if (!value) {
    return;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('S3_PUBLIC_BASE_URL / R2_PUBLIC_BASE_URL must be a valid http(s) URL in production.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('S3_PUBLIC_BASE_URL / R2_PUBLIC_BASE_URL must be a valid http(s) URL in production.');
  }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
    throw new Error(
      'S3_PUBLIC_BASE_URL / R2_PUBLIC_BASE_URL must be a public http(s) URL in production, not localhost.',
    );
  }
}

if (process.env.NODE_ENV === 'production' && !process.env.NEXT_PHASE) {
  assertR2PublicBaseUrlForProduction({
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PHASE: process.env.NEXT_PHASE,
    S3_PUBLIC_BASE_URL: parsed.S3_PUBLIC_BASE_URL,
    R2_PUBLIC_BASE_URL: parsed.R2_PUBLIC_BASE_URL,
  });
}

// Read on use: applyLiveAppUrl() updates it when the address is changed in Settings.
Object.defineProperty(parsed, 'APP_URL', {
  enumerable: true,
  configurable: true,
  get: () =>
    process.env.LIVE_APP_URL?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000',
});

export const env = parsed;
