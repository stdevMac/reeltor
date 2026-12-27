import { createHash, randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import IORedis from 'ioredis';
import { getTranslations } from 'next-intl/server';
import { db, users } from '@reeltor/db';
import { defaultLocale, isLocale } from '@reeltor/i18n';
import { sendEmail } from '@reeltor/storage-notify/email';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { getInstanceConfig } from '@/lib/instance-config';
import { waitForRedisReady } from '@/lib/redis-ready';
import { env } from '@/env';

export const runtime = 'nodejs';

const RESET_TTL_SECONDS = 3600;
const RESET_KEY_PREFIX = 'reeltor:pw-reset:';

const bodySchema = z.object({
  email: z.string().trim().email().max(320),
  locale: z.enum(['en', 'es-AR', 'pt-BR']).optional(),
});

let _redis: IORedis | null = null;
function getRedis(): IORedis {
  if (!_redis) {
    _redis = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1000,
      commandTimeout: 1000,
    });
    _redis.on('error', () => {});
  }
  return _redis;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function POST(req: Request) {
  const ip = clientIpFromHeaders(req.headers);
  const ipRl = await checkRateLimit(`auth:forgot:${ip}`, 10, 900);
  if (!ipRl.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many requests. Please wait a few minutes and try again.',
      },
      { status: 429, headers: { 'Retry-After': String(ipRl.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_json', message: 'Request body must be valid JSON.' },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_input',
        message: 'Please provide a valid email address.',
      },
      { status: 400 },
    );
  }

  const email = parsed.data.email.trim().toLowerCase();
  const emailRl = await checkRateLimit(`auth:forgot:email:${email}`, 5, 900);
  if (!emailRl.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many requests. Please wait a few minutes and try again.',
      },
      { status: 429, headers: { 'Retry-After': String(emailRl.retryAfter) } },
    );
  }

  // Checked before the account lookup so an outage answers the same way for
  // every email, instead of claiming a link is on its way.
  const redis = getRedis();
  try {
    await waitForRedisReady(redis);
    await redis.ping();
  } catch (err) {
    console.error('[auth/forgot-password] Redis unavailable', err);
    return NextResponse.json(
      {
        error: 'service_unavailable',
        message: 'Password reset is temporarily unavailable.',
      },
      { status: 503 },
    );
  }

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      locale: users.locale,
      sessionVersion: users.sessionVersion,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  // Never reveal whether the email exists.
  if (!user) {
    return NextResponse.json({ ok: true });
  }

  try {
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    // Bound to session_version, which every password change bumps: using one
    // link also voids the other links still sitting in the inbox.
    await redis.set(
      `${RESET_KEY_PREFIX}${tokenHash}`,
      `${user.id}:${user.sessionVersion}`,
      'EX',
      RESET_TTL_SECONDS,
    );

    const instance = await getInstanceConfig().catch(() => null);
    const baseUrl = (instance?.appUrl || env.APP_URL).replace(/\/$/, '');
    const brand = instance?.productName || 'Realtor';
    const userLocale =
      parsed.data.locale ??
      (isLocale(user.locale) ? user.locale : defaultLocale);
    const resetUrl = `${baseUrl}/${userLocale}/reset-password?token=${encodeURIComponent(rawToken)}`;

    const t = await getTranslations({
      locale: userLocale,
      namespace: 'auth.resetEmail',
    });
    const subject = t('subject', { brand });
    const heading = t('heading');
    const bodyText = t('body', { brand });
    const ctaLabel = t('cta');
    const expiryNote = t('expiry');

    const text = `${heading}\n\n${bodyText}\n\n${ctaLabel}: ${resetUrl}\n\n${expiryNote}`;
    const html = `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#171717">
  <h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(heading)}</h1>
  <p style="font-size:15px;line-height:1.5;margin:0 0 20px">${escapeHtml(bodyText)}</p>
  <p style="margin:0 0 20px">
    <a href="${escapeHtml(resetUrl)}" style="display:inline-block;padding:12px 20px;background:#171717;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600">${escapeHtml(ctaLabel)}</a>
  </p>
  <p style="font-size:13px;color:#525252;margin:0">${escapeHtml(expiryNote)}</p>
</div>`;

    // Not awaited: an SMTP round trip only happens for real accounts, so waiting
    // for it would reveal which emails exist.
    void sendEmail({
      to: user.email,
      subject,
      text,
      html,
    })
      .then((result) => {
        if (!result.sent) {
          console.error('[auth/forgot-password] reset email not sent', result.skipped);
        }
      })
      .catch((err: unknown) => {
        console.error('[auth/forgot-password] failed to send reset email', err);
      });
  } catch (err) {
    console.error('[auth/forgot-password] failed to issue reset token', err);
  }

  return NextResponse.json({ ok: true });
}
