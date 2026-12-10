import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { agentProfile, db } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { handleApiError } from '@/lib/api';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  buildExportFilename,
  exportUserData,
  serializeExport,
} from '@/lib/export-user-data';

export const runtime = 'nodejs';

// JSON dump of every inventoried row the agent owns. Matches the marketing
// FAQ promise ("your listings and lead history stay accessible") and gives a
// GDPR-style "right to portability" answer. Backed only by READ queries —
// never mutates. Implementation lives in export-user-data.ts so completeness
// tests can exercise the service without HTTP.
//
// Notes:
//   - Binary artefacts (R2 bytes) are never inlined — only mediaManifest
//     metadata (key + optional public URL) ships.
//   - Auth/webhook secrets are redacted.
//   - One request per minute per user is plenty for a manual download;
//     anything higher is almost certainly accidental.
const RL_LIMIT = 4;
const RL_WINDOW_S = 60;

export async function GET() {
  try {
    const user = await ensureUser();
    const rl = await checkRateLimit(
      `me-export:${user.id}`,
      RL_LIMIT,
      RL_WINDOW_S,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: rl.retryAfter },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
      );
    }

    const body = await exportUserData(user.id);

    const [profile] = await db
      .select({ slug: agentProfile.slug })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id));
    const filename = buildExportFilename({
      slugOrUserId: profile?.slug ?? user.id,
      exportedAt: new Date(body.exportedAt),
    });

    return new NextResponse(serializeExport(body), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
