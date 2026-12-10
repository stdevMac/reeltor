import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Web container liveness.
 *
 * Production docker-compose uses this route as the web service healthcheck, so
 * it must answer only "can this Next.js process serve requests?". Background
 * service heartbeat readiness lives at /api/ready.
 *
 * Env validity is part of that question, not readiness. A process whose
 * production env guards throw can NEVER serve a request: it is a permanent
 * property of the process, not a transient dependency. Until this route
 * checked it, a fatally misconfigured container reported healthy to Docker
 * forever while every real page 500d, because Next standalone evaluates route
 * modules lazily and this route imported nothing but next/server.
 *
 * Non-secret release identity fields are included when the deploy path injects
 * RELEASE_SHA / RELEASE_MANIFEST_DIGEST so the release workflow can assert the
 * exact immutable revision is live.
 */
export async function GET() {
  try {
    await import('@/env');
  } catch (err) {
    // 503, and echo the guard's own message: it names the missing variable, and
    // this is the one place an operator is guaranteed to look.
    return NextResponse.json(
      {
        ok: false,
        service: 'web',
        error: err instanceof Error ? err.message : 'environment validation failed',
      },
      { status: 503 },
    );
  }

  const releaseSha = process.env.RELEASE_SHA?.trim() || undefined;
  const releaseManifestDigest = process.env.RELEASE_MANIFEST_DIGEST?.trim() || undefined;

  return NextResponse.json(
    {
      ok: true,
      service: 'web',
      ...(releaseSha ? { releaseSha } : {}),
      ...(releaseManifestDigest ? { releaseManifestDigest } : {}),
    },
    { status: 200 },
  );
}
