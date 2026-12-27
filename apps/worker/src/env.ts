import { z } from 'zod';

function emptyOrWhitespaceToUndefined(value: unknown): unknown {
  if (value == null) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
}

function defaultedString(defaultValue: string) {
  return z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.string().min(1).default(defaultValue),
  );
}

const schema = z.object({
  REDIS_URL: defaultedString('redis://localhost:6379'),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(1),
  MEDIA_CONCURRENCY: z.coerce.number().int().positive().default(1),
  IMPORTS_CONCURRENCY: z.coerce.number().int().positive().default(2),
  NOTIFICATIONS_CONCURRENCY: z.coerce.number().int().positive().default(4),
  SCRAPE_CONCURRENCY: z.coerce.number().int().positive().default(2),
  OPENROUTER_API_KEY: defaultedString('placeholder'),
  SENTRY_DSN_WORKER: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  CONTEXT_DEV_API_KEY: z.string().optional(),
  AUTH_SECRET: defaultedString('placeholder'),
});

export function assertRedisUrlTrustedForProduction(redisUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch {
    throw new Error(
      'REDIS_URL must be a valid redis URL in production. ' +
        'Use redis://:YOUR_PASSWORD@host:6379 or rediss://host:6379.',
    );
  }

  const protocol = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (protocol === 'rediss') return;
  if (protocol !== 'redis') {
    throw new Error(
      `REDIS_URL must use redis:// or rediss:// in production (got ${parsed.protocol}).`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalhost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]';
  if (isLocalhost) return;

  if (parsed.password.length > 0) return;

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

const parsed = schema.parse(process.env);

if (process.env.NODE_ENV === 'production' && !process.env.NEXT_PHASE) {
  if (parsed.AUTH_SECRET === 'placeholder') {
    throw new Error(
      'AUTH_SECRET is still the placeholder value. Set the same real secret the web app uses before deploying the worker.',
    );
  }
  if (parsed.REDIS_URL === 'redis://localhost:6379') {
    throw new Error('REDIS_URL must be set to the production Redis URL (not localhost).');
  }
  assertRedisUrlTrustedForProduction(parsed.REDIS_URL);
}

export const env = parsed;
