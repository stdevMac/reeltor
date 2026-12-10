/**
 * POST /api/listings/import-from-profile
 *
 * Body: { url: string }  (an agency / broker profile page on a supported portal)
 *
 *   200 { id, status: 'pending' }              batch created, worker will crawl
 *   400 { error: 'invalid_body' | 'unsupported_profile_source' }
 *   402 { error: 'subscription_required' | 'import_limit_exceeded' }
 *   403 { error: 'viewer_read_only' }
 *   429 { error: 'rate_limited' }
 *
 * The cap check here is a courtesy gate so an agent with zero imports left is
 * told immediately. It is NOT the enforcement point: fanOutImportBatch
 * re-checks the cap inside its own transaction, because a profile crawl takes
 * long enough for this number to go stale.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createImportBatchWithExpandOutbox,
  workspaceOrgId,
  type WorkspaceScope,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { detectProfileSource } from '@/lib/listing-import';
import { importCapState } from '@/lib/import-cap';

export const runtime = 'nodejs';

const Body = z.object({ url: z.string().min(1).max(2000) });

// A bulk crawl is one browser session plus up to `maxUrls` scrapes. Far
// tighter than the 5/min single paste.
const RL_LIMIT = 2;
const RL_WINDOW_S = 600;

export async function POST(req: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  let scope: WorkspaceScope;
  try {
    ({ scope } = await assertNotViewer());
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(
    `import-from-profile:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  const detected = await detectProfileSource(parsed.data.url);
  if (!detected) {
    return NextResponse.json(
      { error: 'unsupported_profile_source' },
      { status: 400 },
    );
  }

  const cap = await importCapState(user.id);
  if (!cap.allowed) {
    return NextResponse.json(
      {
        error: 'import_limit_exceeded',
        cap: cap.cap,
        used: cap.used,
      },
      { status: 429 },
    );
  }

  let created;
  try {
    created = await createImportBatchWithExpandOutbox({
      userId: user.id,
      orgId: workspaceOrgId(scope),
      profileUrl: parsed.data.url,
      source: detected.source,
    });
  } catch (err) {
    if (
      err instanceof Error &&
      err.name === 'ImportBatchWorkspaceAuthorizationError'
    ) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  // No immediate Redis publish. The outbox publisher polls about every 2s,
  // which is nothing next to a profile crawl, and one fewer failure mode.
  return NextResponse.json({ id: created.id, status: 'pending' });
}
