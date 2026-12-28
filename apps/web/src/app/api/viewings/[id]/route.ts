import { NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  agentProfile,
  conversations,
  insertOutbox,
  listings,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  schedulingSettings,
  users,
  viewings,
} from '@reeltor/db';
import {
  approveViewing,
  cancelViewing,
  declineViewing,
  type ViewingNotification,
} from '@reeltor/scheduling';
import { viewingLabelForBuyer } from '@reeltor/listings';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { handleApiError } from '@/lib/api';
import { env } from '@/env';
import { viewingPagePath } from '@/lib/chat-locale';

export const runtime = 'nodejs';

interface Ctx {
  params: Promise<{ id: string }>;
}
const Body = z.object({ action: z.enum(['approve', 'decline', 'cancel']) });
let beforeViewingDecisionIntentForTests: (() => Promise<void>) | null = null;
let afterViewingDecisionLockForTests: (() => Promise<void>) | null = null;

export function __setBeforeViewingDecisionIntentForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeViewingDecisionIntentForTests = hook;
}

export function __setAfterViewingDecisionLockForTests(
  hook: (() => Promise<void>) | null,
): void {
  afterViewingDecisionLockForTests = hook;
}

export async function POST(req: Request, ctx: Ctx) {
  try {
    return await handlePost(req, ctx);
  } catch (err) {
    // L1: /api/viewings is NOT edge-protected, so an anonymous caller reaches
    // the handler and ensureUser() THROWS UnauthenticatedError (it never
    // returns null). Route it through handleApiError so unauth maps to 401, not
    // a generic 500.
    return handleApiError(err);
  }
}

async function handlePost(req: Request, ctx: Ctx) {
  const { user } = await assertNotViewer();
  const { id } = await ctx.params;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'invalid_json' },
      { status: 400 },
    );
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success)
    return NextResponse.json(
      { ok: false, error: 'invalid_action' },
      { status: 400 },
    );

  await beforeViewingDecisionIntentForTests?.();
  const outcome = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, user.id);
    const scope = await resolveWorkspaceScope(user.id, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new ViewerReadOnlyError();
    }
    await afterViewingDecisionLockForTests?.();

    const [owned] = await tx
      .select({ status: viewings.status, startAt: viewings.startAt })
      .from(viewings)
      .where(and(eq(viewings.id, id), actorRecordPredicate(scope, viewings)))
      .limit(1);
    if (!owned) return { kind: 'not-found' as const };

    const fn =
      parsed.data.action === 'approve'
        ? approveViewing
        : parsed.data.action === 'decline'
          ? declineViewing
          : cancelViewing;
    const updated = await fn(id, scope, tx);
    if (!updated) {
      const open =
        owned.status === 'pending' ||
        (owned.status === 'confirmed' && parsed.data.action === 'cancel');
      return open && owned.startAt <= new Date()
        ? { kind: 'viewing-passed' as const }
        : { kind: 'invalid-transition' as const };
    }

    const [listing] = updated.listingId
      ? await tx
          .select()
          .from(listings)
          .where(eq(listings.id, updated.listingId))
          .limit(1)
      : [];
    const [profile] = await tx
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1);
    const [owner] = await tx
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    const [convo] = updated.conversationId
      ? await tx
          .select({ buyerLocale: conversations.buyerLocale })
          .from(conversations)
          .where(eq(conversations.id, updated.conversationId))
          .limit(1)
      : [{ buyerLocale: null as string | null }];

    const decision: 'confirmed' | 'declined' | 'cancelled' =
      parsed.data.action === 'approve'
        ? 'confirmed'
        : parsed.data.action === 'decline'
          ? 'declined'
          : 'cancelled';
    const manageUrl =
      decision === 'confirmed' && updated.buyerToken
        ? `${env.APP_URL}${viewingPagePath(updated.buyerToken, convo?.buyerLocale, owner?.locale)}`
        : null;
    const notification: ViewingNotification = {
      kind: 'buyer_decision',
      userId: user.id,
      viewingId: updated.id,
      buyerJid: updated.buyerJid,
      conversationId: updated.conversationId,
      listingId: updated.listingId,
      decision,
      ...(decision === 'cancelled' ? { cancelReason: 'agent' as const } : {}),
      ...(manageUrl ? { manageUrl } : {}),
      startAtIso: updated.startAt.toISOString(),
      listingLabel: listing
        ? viewingLabelForBuyer(
            listing,
            decision === 'confirmed',
            convo?.buyerLocale ?? owner?.locale,
          )
        : null,
      agentTimezone: profile?.timezone ?? null,
      locale: owner?.locale ?? null,
      buyerLocale: convo?.buyerLocale ?? null,
    };
    await insertOutbox(tx, {
      topic: 'viewing-notification',
      dedupeKey: `viewing-decision_${updated.id}_${updated.status}`,
      payload: { notification },
    });

    // Push the confirmed/cancelled state into any connected calendar. Same
    // transaction as the status change, so a crash cannot leave the agent's
    // calendar disagreeing with the app. Keyed on (viewing, status) so a
    // re-decision produces a new sync rather than deduping into the old one.
    await insertOutbox(tx, {
      topic: 'calendar-event-sync',
      dedupeKey: `calendar-event-sync_${updated.id}_${updated.status}`,
      payload: { viewingId: updated.id },
    });

    if (parsed.data.action === 'approve' && updated.status === 'confirmed') {
      const [settings] = await tx
        .select({ reminderLeadMin: schedulingSettings.reminderLeadMin })
        .from(schedulingSettings)
        .where(eq(schedulingSettings.userId, user.id))
        .limit(1);
      const runAt = new Date(
        updated.startAt.getTime() - (settings?.reminderLeadMin ?? 120) * 60_000,
      );
      if (runAt.getTime() > Date.now()) {
        await insertOutbox(tx, {
          topic: 'viewing-reminder',
          dedupeKey: `viewing-reminder_${updated.id}`,
          payload: { viewingId: updated.id, runAtIso: runAt.toISOString() },
        });
      }
    }
    return { kind: 'updated' as const, status: updated.status };
  });

  if (outcome.kind === 'not-found')
    return NextResponse.json(
      { ok: false, error: 'not_found' },
      { status: 404 },
    );
  if (outcome.kind === 'invalid-transition')
    return NextResponse.json(
      { ok: false, error: 'invalid_transition' },
      { status: 409 },
    );
  if (outcome.kind === 'viewing-passed')
    return NextResponse.json(
      { ok: false, error: 'viewing_passed' },
      { status: 409 },
    );
  return NextResponse.json({ ok: true, status: outcome.status });
}
