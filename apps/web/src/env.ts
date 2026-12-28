import { z } from 'zod';

const isProd = process.env.NODE_ENV === 'production';
const isBuildPhase = process.env.NEXT_PHASE === 'phase-production-build';

/**
 * Optional positive int from env. Empty/whitespace strings preprocess to
 * undefined so optional numeric vars degrade cleanly instead of boot-crashing
 * via z.coerce.number() on "" (→ 0 → fails .positive()).
 */
function emptyOrWhitespaceToUndefined(value: unknown): unknown {
  if (value == null) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
}

const optionalPositiveIntEnv = z.preprocess(
  emptyOrWhitespaceToUndefined,
  z.coerce.number().int().positive().optional(),
);

function defaultedString(defaultValue: string) {
  return z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.string().min(1).default(defaultValue),
  );
}

const schema = z.object({
  DATABASE_URL: isBuildPhase
    ? defaultedString('postgresql://build-placeholder@localhost:5432/reeltor')
    : z.string().min(1),
  REDIS_URL: defaultedString('redis://localhost:6379'),
  AUTH_SECRET: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z
      .string()
      .default('placeholder')
      .refine(
        (value) => value === 'placeholder' || value.trim().length >= 32,
        'AUTH_SECRET must be at least 32 characters',
      ),
  ),
  MARKETING_RETENTION_HMAC_KEY: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z
      .string()
      .default('placeholder')
      .refine(
        (value) => value === 'placeholder' || value.trim().length >= 32,
        'MARKETING_RETENTION_HMAC_KEY must be at least 32 characters',
      ),
  ),
  MARKETING_RETENTION_HMAC_OLD_KEYS: z
    .string()
    .optional()
    .refine(
      (value) =>
        !value ||
        value
          .split(',')
          .map((key) => key.trim())
          .filter(Boolean)
          .every((key) => key.length >= 32 && key !== 'placeholder'),
      'MARKETING_RETENTION_HMAC_OLD_KEYS entries must each be at least 32 characters',
    ),
  AUTH_GOOGLE_ID: defaultedString('placeholder'),
  AUTH_GOOGLE_SECRET: defaultedString('placeholder'),
  CAPTCHA_PROVIDER: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.enum(['none', 'altcha', 'turnstile']).optional(),
  ),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
  OPENROUTER_API_KEY: defaultedString('placeholder'),
  OPENROUTER_CHAT_MODEL: defaultedString('google/gemini-2.5-flash'),
  EMAIL_PROVIDER: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.enum(['log', 'smtp', 'resend']).optional(),
  ),
  EMAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: defaultedString('Realtor <noreply@localhost>'),
  BUSINESS_POSTAL_ADDRESS: z.string().optional(),
  SUPPORT_EMAIL: defaultedString('support@localhost'),
  SUPPORT_WHATSAPP_E164: z.string().optional(),
  SUPPORT_HOURS_UTC: defaultedString('12:00-21:00'),
  SUPPORT_DAYS: defaultedString('mon,tue,wed,thu,fri'),
  APP_URL: defaultedString('http://localhost:3000'),
  GOOGLE_CALENDAR_CLIENT_ID: z.string().optional(),
  GOOGLE_CALENDAR_CLIENT_SECRET: z.string().optional(),
  SENTRY_DSN_WEB: z.string().optional(),
  STORAGE_DRIVER: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.enum(['local', 's3']).optional(),
  ),
  STORAGE_DIR: z.string().optional(),
  STORAGE_SIGNING_SECRET: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_BASE_URL: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.string().optional(),
  S3_PROXY_UPLOADS: z.string().optional(),
  R2_PUBLIC_BASE_URL: z.string().optional(),
  GEOCODER_BASE_URL: z.string().optional(),
  GEOCODER_REVERSE_URL: z.string().optional(),
  GEOCODER_EMAIL: z.string().optional(),
  GEOCODER_API_KEY: z.string().optional(),
  GEOCODER_USER_AGENT: z.string().optional(),
  ADMIN_EMAILS: z.string().optional(),
  WA_META_DISPLAY_PHONE_NUMBER: z.string().optional(),
  // Optional self-hosted team/workspace soft limits (unset = unlimited or default).
  MAX_TEAM_MEMBERS: optionalPositiveIntEnv,
  MAX_ACTIVE_LISTINGS: optionalPositiveIntEnv,
  MAX_IMPORTS_PER_MONTH: optionalPositiveIntEnv,
  DEMO_CALL_BOOKING_URL: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.string().url().optional(),
  ),
  COMMERCIAL_BANNER_URL: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z
      .string()
      .url()
      .refine((value) => {
        try {
          const parsedUrl = new URL(value);
          return parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:';
        } catch {
          return false;
        }
      }, 'COMMERCIAL_BANNER_URL must be an http(s) URL')
      .optional(),
  ),
  OPS_ASSISTANT_PER_USER_DAILY_SPEND_CAP_USD: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.coerce.number().positive().optional(),
  ),
});

// GET /api/health returns this message to anyone, and it lands in boot logs.
const SECRET_ENV_NAME = /SECRET|KEY|PASS|TOKEN|DATABASE_URL|REDIS_URL|DSN/;

function describeEnvIssues(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const name = issue.path.join('.') || '(unknown variable)';
    const raw = process.env[name];
    const state =
      raw === undefined
        ? ' (currently unset)'
        : raw.trim() === ''
          ? ' (currently set to an empty value)'
          : SECRET_ENV_NAME.test(name)
            ? ' (currently set, value hidden)'
            : ` (currently "${raw}")`;
    return `  - ${name}: ${issue.message}${state}`;
  });
  return [
    'Invalid environment for the Realtor web app. Fix these variables, then restart:',
    ...lines,
    '',
    'The template with every variable and what it is for is .env.example.',
    'Note: a bare "KEY=" line in a Docker env_file sets that variable to an EMPTY',
    'value, not to unset, so a built-in default never applies to it. Either give the',
    'variable a real value or delete the line entirely.',
  ].join('\n');
}

let parsed: z.infer<typeof schema>;
try {
  parsed = schema.parse(process.env);
} catch (error) {
  if (error instanceof z.ZodError) {
    throw new Error(describeEnvIssues(error), { cause: error });
  }
  throw error;
}

function assertPublicHttpUrl(name: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`${name} must be set in production.`);
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${name} must be a valid http(s) URL in production.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${name} must be a valid http(s) URL in production.`);
  }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
    throw new Error(
      `${name} must be a public http(s) URL in production, not localhost.`,
    );
  }
}

const EMAIL_SENDER_PATTERN = /[^\s<>@",]+@[^\s<>@",]+\.[^\s<>@",]+/;

export function assertUsableEmailSender(name: string, value: string): void {
  const trimmed = value.trim();
  if (trimmed && EMAIL_SENDER_PATTERN.test(trimmed)) return;
  throw new Error(
    `${name} ("${value}") is not a usable sender address. Set it to ` +
      'no-reply@yourdomain.com or "Realtor <no-reply@yourdomain.com>".',
  );
}

export function assertRedisUrlTrustedForProduction(redisUrl: string): void {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(redisUrl);
  } catch {
    throw new Error(
      'REDIS_URL must be a valid redis URL in production. ' +
        'Use redis://:YOUR_PASSWORD@host:6379 or rediss://host:6379.',
    );
  }

  const protocol = parsedUrl.protocol.replace(/:$/, '').toLowerCase();
  if (protocol === 'rediss') return;
  if (protocol !== 'redis') {
    throw new Error(
      `REDIS_URL must use redis:// or rediss:// in production (got ${parsedUrl.protocol}).`,
    );
  }

  const host = parsedUrl.hostname.toLowerCase();
  const isLocalhost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]';
  if (isLocalhost) return;

  if (parsedUrl.password.length > 0) return;

  // Explicit opt-in for managed platforms whose private-network Redis has no
  // password (for example Render Key Value). Never set it for a reachable host.
  if (process.env.REDIS_ALLOW_PASSWORDLESS?.trim().toLowerCase() === 'true') return;

  throw new Error(
    'REDIS_URL must use authentication or TLS in production for non-localhost hosts. ' +
      'Set redis://:YOUR_PASSWORD@host:6379 or rediss://host:6379. ' +
      'Passwordless redis:// on a remote host is not allowed unless the host is only ' +
      'reachable on a private network and REDIS_ALLOW_PASSWORDLESS=true is set.',
  );
}

if (isProd && !isBuildPhase) {
  const placeholders: [string, string, string][] = [
    ['AUTH_SECRET', parsed.AUTH_SECRET, 'placeholder'],
  ];
  for (const [name, value, placeholder] of placeholders) {
    if (value === placeholder) {
      throw new Error(
        `${name} is still the placeholder value. Set the real value before deploying (see .env.example).`,
      );
    }
  }
  if (parsed.REDIS_URL !== 'redis://localhost:6379') {
    assertRedisUrlTrustedForProduction(parsed.REDIS_URL);
  }
  if (parsed.RESEND_API_KEY) {
    assertUsableEmailSender('EMAIL_FROM', parsed.EMAIL_FROM ?? parsed.RESEND_FROM);
  }
  const publicBase = parsed.S3_PUBLIC_BASE_URL ?? parsed.R2_PUBLIC_BASE_URL;
  if (publicBase) {
    assertPublicHttpUrl('S3_PUBLIC_BASE_URL', publicBase);
  }
}

// Read on use: applyLiveAppUrl() updates it when the address is changed in Settings.
Object.defineProperty(parsed, 'APP_URL', {
  enumerable: true,
  configurable: true,
  get: () =>
    process.env.LIVE_APP_URL?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000',
});

export const env = parsed;
