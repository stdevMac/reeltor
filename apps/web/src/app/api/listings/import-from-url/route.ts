/**
 * POST /api/listings/import-from-url
 *
 * Track 05 — URL paste-to-import.
 *
 * Body: { url: string }
 *
 * Returns:
 *   200 { id, status: 'pending' }                            — scrape enqueued
 *   400 { error: 'invalid_body' | 'unsupported_source' }     — pre-flight reject
 *   401                                                      — caller is not signed in
 *
 * The scrape itself runs in the worker (which ships the Playwright/chromium
 * image — the web container does not, so scraping here always crashed). We
 * insert a `pending` listing_imports row + scrape-listing outbox event in one
 * transaction, best-effort publish to BullMQ, and return the id; the UI polls
 * /api/listings/import-from-url/[id]/status until it resolves. If process death
 * skips the Redis publish, the worker outbox publisher recovers.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ImportCapExceededError, type WorkspaceScope } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  detectSource,
  createImportWithScrapeOutbox,
  ImportWorkspaceAuthorizationError,
} from '@/lib/listing-import';
import { enqueueScrapeListing } from '@/lib/scrape-listing-queue';
import { importCapState } from '@/lib/import-cap';

export const runtime = 'nodejs';

const Body = z.object({
  url: z.string().min(1).max(2000),
});

// Playwright scrape is expensive — 5 req/min per user.
const RL_LIMIT = 5;
const RL_WINDOW_S = 60;

export async function POST(req: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }

  // FIX B: read-only (viewer) members share the team's live access but must not
  // create content. No-op for solo users and manager/agent members.
  let importScope: WorkspaceScope;
  try {
    const { scope } = await assertNotViewer();
    importScope = scope;
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(
    `import-from-url:${user.id}`,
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

  const detected = await detectSource(parsed.data.url);
  if (!detected) {
    return NextResponse.json({ error: 'unsupported_source' }, { status: 400 });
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
    created = await createImportWithScrapeOutbox({
      userId: user.id,
      url: parsed.data.url,
      scope: importScope,
      maxImports: cap.cap,
    });
  } catch (err) {
    if (err instanceof ImportWorkspaceAuthorizationError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    if (err instanceof ImportCapExceededError) {
      return NextResponse.json(
        { error: 'import_limit_exceeded', cap: err.cap, used: err.used },
        { status: 429 },
      );
    }
    throw err;
  }

  // Best-effort immediate publish for latency. Correctness does not depend
  // on this — the outbox row is already committed and the worker publisher
  // will reclaim it. Duplicate jobId is safe (BullMQ no-ops / returns existing).
  if (!created.reused) {
    try {
      await enqueueScrapeListing(
        created.id,
        user.id,
        created.orgId,
        created.normalizedUrl,
        { jobId: `scrape-listing_${created.id}` },
      );
    } catch (err) {
      console.error(
        '[import-from-url] immediate scrape enqueue failed; outbox will recover',
        err,
      );
    }
  }

  return NextResponse.json(
    { id: created.id, status: 'pending' },
    { status: 200 },
  );
}
