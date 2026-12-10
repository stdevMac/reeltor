/**
 * POST /api/listings/import-text
 *
 * $0 Paste Listing Text importer: parses pasted property copy via
 * `parseListingText` (LLM extraction when configured, deterministic EN/ES/PT
 * regex fallback otherwise) and persists a succeeded `listing_imports` row so
 * the agent confirms fields in `/app/listings/new?importId=<id>`.
 */
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, listingImports, workspaceOrgId, type WorkspaceScope } from '@reeltor/db';
import { getAgentProfileByUserId } from '@reeltor/listings';
import { parseListingText, scrapedToImportMeta } from '@reeltor/scrapers';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { importCapState } from '@/lib/import-cap';

export const runtime = 'nodejs';

const Body = z.object({
  text: z.string().trim().min(10).max(20_000),
  locale: z.enum(['en', 'es-AR', 'pt-BR']).optional(),
});

const RL_LIMIT = 10;
const RL_WINDOW_S = 60;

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

  const rl = await checkRateLimit(`import-text:${user.id}`, RL_LIMIT, RL_WINDOW_S);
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

  const parsedBody = Body.safeParse(json);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'invalid_body', details: parsedBody.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const cap = await importCapState(user.id);
  if (!cap.allowed) {
    return NextResponse.json(
      { error: 'import_limit_exceeded', cap: cap.cap, used: cap.used },
      { status: 429 },
    );
  }

  const result = await parseListingText({
    text: parsedBody.data.text,
    locale: parsedBody.data.locale,
  });

  const { listingMeta } = scrapedToImportMeta(result.listing);
  const profile = await getAgentProfileByUserId(user.id);
  if (profile?.market) {
    listingMeta.market = profile.market;
  } else {
    delete listingMeta.market;
  }

  const [row] = await db
    .insert(listingImports)
    .values({
      userId: user.id,
      orgId: workspaceOrgId(scope),
      sourceUrl: `text:${randomUUID()}`,
      sourceKind: 'text',
      status: 'succeeded',
      payload: {
        listingMeta,
        photos: [],
        source: 'paste_text',
      },
    })
    .returning();

  if (!row) {
    return NextResponse.json({ error: 'import_persist_failed' }, { status: 500 });
  }

  return NextResponse.json(
    {
      id: row.id,
      status: 'succeeded',
      extractionMethod: result.extractionMethod,
    },
    { status: 200 },
  );
}
