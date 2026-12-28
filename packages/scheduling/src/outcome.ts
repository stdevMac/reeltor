import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  viewings,
  visibleConversationsPredicate,
  type WorkspaceScope,
  type WorkspaceScopeExecutor,
} from '@reeltor/db';

export type ViewingOutcome = 'attended' | 'no_show' | 'cancelled_onsite';
export type ViewingOutcomeSource = 'agent_whatsapp' | 'agent_web';

/**
 * Terminal status implied by an outcome.
 *
 * 'completed' has existed in viewing_status since migration 0029 and no code
 * path ever wrote it. Recording an outcome is what makes a viewing done: both
 * 'attended' and 'no_show' mean the appointment is over and known. An on-site
 * cancellation is a cancellation.
 */
export function statusForOutcome(
  outcome: ViewingOutcome,
): 'completed' | 'cancelled' {
  return outcome === 'cancelled_onsite' ? 'cancelled' : 'completed';
}

// Numbered options first (the WhatsApp prompt lists them), then unambiguous
// plain-language answers in the three market languages. Never a bare "sí", "yes"
// or "no": the agent's personal number is a general command channel, where that
// answers the question of some buyer.
const ATTENDED = /^(1|vino|vinieron|asistio|asistió|veio|vieram|compareceu|compareceram|came|(they|he|she) came|they showed up|showed up)$/i;
const NO_SHOW = /^(2|no show|no-show|noshow|no vino|no vinieron|no asistio|no asistió|nao veio|não veio|nao compareceu|não compareceu|didn['’]?t show( up)?|did not show( up)?|(they )?didn['’]?t come)$/i;
const CANCELLED_ONSITE = /^(3|cancelled|canceled|cancelada|cancelado|cancelou|se cancelo|se canceló|se cancel[oó] en el lugar|cancell?ed on site|cancelada no local)$/i;

/** Parse an agent's reply to the post-viewing prompt, or null to fall through. */
export function parseOutcomeReply(text: string): ViewingOutcome | null {
  if (text.length > 200) return null;
  const t = text.trim().replace(/\s+/g, ' ').replace(/[.!)]+$/, '');
  if (t.length === 0) return null;
  if (ATTENDED.test(t)) return 'attended';
  if (NO_SHOW.test(t)) return 'no_show';
  if (CANCELLED_ONSITE.test(t)) return 'cancelled_onsite';
  return null;
}

export interface RecordOutcomeResult {
  ok: boolean;
  viewingId: string;
  outcome: ViewingOutcome;
}

/**
 * Write an outcome onto a viewing the actor owns. Idempotent: an already-decided
 * outcome is left alone (the `outcome IS NULL` predicate), so a duplicate
 * WhatsApp reply or a double-tap in the agenda cannot flip a recorded result.
 */
export async function recordViewingOutcome(args: {
  viewingId: string;
  scope: WorkspaceScope;
  outcome: ViewingOutcome;
  source: ViewingOutcomeSource;
  now?: Date;
  executor?: WorkspaceScopeExecutor;
}): Promise<RecordOutcomeResult | null> {
  const { viewingId, scope, outcome, source } = args;
  if (scope.kind === 'organization' && scope.role === 'viewer') return null;
  const now = args.now ?? new Date();
  const executor = args.executor ?? db;
  const [row] = await executor
    .update(viewings)
    .set({
      outcome,
      outcomeAt: now,
      outcomeSource: source,
      status: statusForOutcome(outcome),
      updatedAt: now,
    })
    .where(
      and(
        eq(viewings.id, viewingId),
        actorRecordPredicate(scope, viewings),
        sql`${viewings.outcome} IS NULL`,
        inArray(viewings.status, ['confirmed', 'pending']),
      ),
    )
    .returning({ id: viewings.id });
  if (!row) return null;
  return { ok: true, viewingId: row.id, outcome };
}

/** The visits an agent was asked about and has not answered yet, newest first. */
export async function findPendingOutcomeViewings(
  userId: string,
  now: Date,
  maxAgeMs = 48 * 60 * 60 * 1000,
): Promise<{ id: string; orgId: string | null }[]> {
  return db
    .select({ id: viewings.id, orgId: viewings.orgId })
    .from(viewings)
    .where(
      and(
        eq(viewings.userId, userId),
        eq(viewings.status, 'confirmed'),
        sql`${viewings.outcome} IS NULL`,
        sql`${viewings.outcomePromptedAt} IS NOT NULL`,
        gte(viewings.outcomePromptedAt, new Date(now.getTime() - maxAgeMs)),
      ),
    )
    .orderBy(sql`${viewings.outcomePromptedAt} DESC`);
}

/** Pure ratio helper so the stat is testable without a database. */
export function computeNoShowRate(counts: {
  attended: number;
  noShow: number;
}): number | null {
  const total = counts.attended + counts.noShow;
  if (total === 0) return null;
  return counts.noShow / total;
}

export interface NoShowStats {
  attended: number;
  noShow: number;
  rate: number | null;
}

/** Workspace-scoped no-show stats since `since` (aggregate view, team-aware). */
export async function noShowStats(
  scope: WorkspaceScope,
  since: Date,
): Promise<NoShowStats> {
  const rows = await db
    .select({ outcome: viewings.outcome, n: sql<number>`count(*)::int` })
    .from(viewings)
    .where(
      and(
        await visibleConversationsPredicate(scope, viewings),
        gte(viewings.outcomeAt, since),
        inArray(viewings.outcome, ['attended', 'no_show']),
      ),
    )
    .groupBy(viewings.outcome);
  const attended = rows.find((r) => r.outcome === 'attended')?.n ?? 0;
  const noShow = rows.find((r) => r.outcome === 'no_show')?.n ?? 0;
  return { attended, noShow, rate: computeNoShowRate({ attended, noShow }) };
}

type OutcomeLocale = 'en' | 'es-AR' | 'pt-BR';

const OUTCOME_PROMPT: Record<
  OutcomeLocale,
  (a: { when: string; label: string; buyerName: string | null }) => string
> = {
  en: ({ when, label, buyerName }) =>
    `How did the ${when} viewing at ${label}${buyerName ? ` with ${buyerName}` : ''} go?
1. They came
2. No show
3. Cancelled on site
Reply with the number.`,
  'es-AR': ({ when, label, buyerName }) =>
    `¿Cómo salió la visita del ${when} en ${label}${buyerName ? ` con ${buyerName}` : ''}?
1. Vino
2. No vino
3. Se canceló en el lugar
Respondé con el número.`,
  'pt-BR': ({ when, label, buyerName }) =>
    `Como foi a visita de ${when} em ${label}${buyerName ? ` com ${buyerName}` : ''}?
1. Compareceu
2. Não compareceu
3. Cancelada no local
Responda com o número.`,
};

/** Agent-facing post-viewing prompt. Option order matches parseOutcomeReply. */
export function buildOutcomePrompt(args: {
  locale: string | null;
  when: string;
  label: string;
  buyerName: string | null;
}): string {
  const locale: OutcomeLocale =
    args.locale === 'es-AR' || args.locale === 'pt-BR' ? args.locale : 'en';
  return OUTCOME_PROMPT[locale]({
    when: args.when,
    label: args.label,
    buyerName: args.buyerName,
  });
}
