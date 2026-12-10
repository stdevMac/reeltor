import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, resolveWorkspaceScope } from '@reeltor/db';
import { recordViewingOutcome, statusForOutcome } from '@reeltor/scheduling';
import { assertNotViewer } from '@/lib/org-context';
import { handleApiError } from '@/lib/api';

export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}

const Body = z.object({
  outcome: z.enum(['attended', 'no_show', 'cancelled_onsite']),
});

export async function POST(req: Request, ctx: Ctx) {
  try {
    // /api/viewings is edge-protected (PROTECTED_PREFIXES), but assertNotViewer
    // still throws for an anonymous caller, so route errors through
    // handleApiError for a 401 instead of a bare 500. Mirrors the sibling route.
    const { user } = await assertNotViewer();
    const { id } = await ctx.params;
    let json: unknown;
    try {
      json = await req.json();
    } catch {
      return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
    }
    const parsed = Body.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: 'invalid_outcome' }, { status: 400 });
    }
    const scope = await resolveWorkspaceScope(user.id);
    const result = await recordViewingOutcome({
      viewingId: id,
      scope,
      outcome: parsed.data.outcome,
      source: 'agent_web',
      executor: db,
    });
    // null covers three cases that are all "nothing to record here" from the
    // caller's point of view: not owned, already has an outcome, or terminal.
    if (!result) {
      return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      status: statusForOutcome(result.outcome),
      outcome: result.outcome,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
