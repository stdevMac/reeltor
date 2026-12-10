import { NextResponse } from 'next/server';
import { createAltchaChallenge } from '@/lib/captcha';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

/**
 * GET /api/captcha/challenge
 *
 * Returns a fresh HMAC-signed SHA-256 Proof-of-Work ALTCHA challenge for
 * self-hosted spam protection (`CAPTCHA_PROVIDER=altcha`). Zero external
 * network calls, zero cookies. Rate-limited per IP to prevent challenge-minting floods.
 */
export async function GET(req?: Request) {
  if (req) {
    const ip = clientIpFromHeaders(req.headers);
    const rl = await checkRateLimit(`captcha:challenge:${ip}`, 60, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        {
          error: 'rate_limited',
          message: 'Too many captcha challenge requests. Please retry shortly.',
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rl.retryAfter),
            'Cache-Control': 'no-store, max-age=0',
          },
        },
      );
    }
  }

  const challenge = await createAltchaChallenge();
  return NextResponse.json(challenge, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
