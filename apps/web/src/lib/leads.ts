import { leadBuyerName } from './lead-buyer-name';
import { listingLabel } from '@/lib/listing-label';
import {
  containsFolded,
  foldSearchText,
  phoneSearchDigits,
} from '@/lib/search-fold';
import { and, count, desc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  actorRecordPredicate,
  aggregateRecordPredicate,
  conversations,
  db,
  followMergedLead,
  leadVisibilityPredicate,
  leads,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
  messages,
  organizations,
  resolveWorkspaceScope,
  visibleConversationsPredicate,
  workspaceOrgId,
  type Lead,
  type LeadPreferences,
  type LeadStage,
} from '@reeltor/db';
import { visibleMessageSql } from '@reeltor/db/message-kind';
import { mergePreferences } from '@reeltor/conversation';

export interface UpsertLeadInput {
  userId: string;
  conversationId: string | null;
  buyerJid: string;
  preferences: LeadPreferences;
  state: 'soft' | 'qualified';
}

export interface LeadRow extends Lead {
  buyerName: string | null;
}

export interface LeadFilters {
  state?: 'soft' | 'qualified';
  stage?: LeadStage;
  temperature?: 'hot' | 'warm' | 'cold';
  hasBudget?: boolean;
  beds?: number;
  sourceListing?: string;
  /** When true, show only sleeping (dormant) leads; default excludes them. */
  dormant?: boolean;
}

export type LeadSort = 'recency' | 'budget';

export interface LeadCursor {
  value: string; // ISO timestamp (recency) or numeric budget string (budget)
  id: string;
}

export interface LeadPage {
  rows: LeadRow[];
  nextCursor: LeadCursor | null;
}

export interface QueryLeadsArgs {
  q: string;
  filters: LeadFilters;
  sort: LeadSort;
  cursor: LeadCursor | null;
  /**
   * Workspace market currency (users.market → defaultCurrency, uppercase ISO).
   * When non-USD, the budget sort ranks leads quoting THIS currency by their
   * native budget (budgetNativeMax) instead of stranding them in the NULL tier.
   * Within one tenant, native budgets share this currency, so they're directly
   * comparable; USD-quoting leads still rank by budgetMaxUsd. Omitting it (or
   * passing USD) preserves the legacy USD-only budget sort.
   */
  workspaceCurrency?: string | null;
}

export const PAGE_SIZE = 25;

// HOT/WARM thresholds (mirror lead-temperature.ts so the temperature filter
// matches the pill). Kept local to avoid importing a client module here.
const HOT_THRESHOLD_MS = 2 * 24 * 60 * 60 * 1000;
const WARM_THRESHOLD_MS = 14 * 24 * 60 * 60 * 1000;

const recencyExpr = sql`coalesce(${leads.lastMessageAt}, ${leads.lastUpdatedAt})`;

// A JSONB ->> extraction is text; casting it straight to numeric/int throws
// "invalid input syntax" and 500s the ENTIRE leads list if any single lead ever
// stored a non-numeric value in that key (a corrupt/legacy import, a hand-edited
// preferences blob). Gate the cast behind a Postgres regex so a bad value
// becomes NULL — ranked/filtered out — instead of poisoning the whole query.
function safeJsonNumeric(key: string) {
  const expr = sql`${leads.preferences}->>${key}`;
  return sql`(CASE WHEN ${expr} ~ '^-?\\d+(\\.\\d+)?$' THEN (${expr})::numeric END)`;
}
/**
 * GIN-accelerated equality on a preferences key.
 *
 * leads_preferences_gin is a default jsonb_ops GIN index: it accelerates
 * CONTAINMENT (`@>`) only. The previous `preferences->>'beds' = '3'` form Seq
 * Scanned every lead. `beds` is written as a JSON NUMBER by the extractor
 * (extract-lead.ts) and by the inline editor (Math.round), but legacy /
 * hand-edited rows can hold a string, so both containment shapes are tried;
 * each is independently index-accelerated.
 */
function jsonEqInt(key: string, value: number) {
  const asNumber = JSON.stringify({ [key]: value });
  const asString = JSON.stringify({ [key]: String(value) });
  return sql`(${leads.preferences} @> ${asNumber}::jsonb OR ${leads.preferences} @> ${asString}::jsonb)`;
}

/**
 * Budget sort expression. In a non-USD workspace, a lead quoting the workspace
 * currency ranks by its native budget (budgetNativeMax); everything else (incl.
 * USD-quoting leads, and ALL leads in a USD workspace) ranks by budgetMaxUsd. We
 * never coalesce the two columns into one expression — that would mix ARS-million
 * magnitudes with USD-thousand magnitudes and produce nonsense ordering.
 */
function budgetSortExpr(workspaceCurrency: string | null | undefined) {
  const code = workspaceCurrency?.toUpperCase();
  if (code && code !== 'USD') {
    return sql`(CASE WHEN upper(${leads.preferences}->>'budgetCurrency') = ${code} THEN ${safeJsonNumeric('budgetNativeMax')} ELSE ${safeJsonNumeric('budgetMaxUsd')} END)`;
  }
  return safeJsonNumeric('budgetMaxUsd');
}

/** The JS-side value matching budgetSortExpr for one lead — keeps the keyset
 *  cursor in lockstep with the orderBy. Returns null when no comparable budget. */
function budgetSortValue(
  prefs: LeadPreferences | null | undefined,
  workspaceCurrency: string | null | undefined,
): number | null {
  const code = workspaceCurrency?.toUpperCase();
  if (code && code !== 'USD' && prefs?.budgetCurrency?.toUpperCase() === code) {
    return typeof prefs.budgetNativeMax === 'number'
      ? prefs.budgetNativeMax
      : null;
  }
  return typeof prefs?.budgetMaxUsd === 'number' ? prefs.budgetMaxUsd : null;
}

type BudgetComparator = 'around' | 'lte';
type BudgetScope = 'usd' | 'workspace_or_usd';

interface ParsedBudgetCriterion {
  amount: number;
  comparator: BudgetComparator;
  scope: BudgetScope;
}

interface ParsedLeadSearchQuery {
  beds: number[];
  budgets: ParsedBudgetCriterion[];
  textTokens: string[];
}

const BED_WORDS = new Set([
  'br',
  'bd',
  'bed',
  'beds',
  'bedroom',
  'bedrooms',
  'dorm',
  'dorms',
  'dormitorio',
  'dormitorios',
  'quarto',
  'quartos',
  'amb',
  'ambiente',
  'ambientes',
]);

const SEARCH_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'busca',
  'buscando',
  'com',
  'con',
  'de',
  'del',
  'do',
  'does',
  'el',
  'em',
  'en',
  'for',
  'in',
  'is',
  'la',
  'las',
  'looking',
  'los',
  'o',
  'os',
  'para',
  'por',
  'procura',
  'procurando',
  'que',
  'quem',
  'quien',
  'the',
  'um',
  'uma',
  'who',
  'whos',
]);

const BUDGET_COMPARATOR_STOPWORDS = new Set([
  'under',
  'below',
  'less',
  'than',
  'max',
  'maximum',
  'hasta',
  'menos',
  'abaixo',
  'ate',
  'up',
  'to',
]);

function tokenizeLeadSearch(q: string): string[] {
  return foldSearchText(q)
    .replace(/[^\p{L}\p{M}\p{N}$%_\\.,+-]+/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.,]+|[.,]+$/g, ''))
    .filter(Boolean);
}

function budgetComparatorLength(tokens: string[], i: number): number {
  const t = tokens[i];
  const next = tokens[i + 1];
  const third = tokens[i + 2];
  if (!t) return 0;
  if (t === 'less' && next === 'than') return 2;
  if (t === 'menos' && next === 'de') return 2;
  if (t === 'abaixo' && next === 'de') return 2;
  if (t === 'up' && next === 'to') return 2;
  if (t === 'no' && next === 'more' && third === 'than') return 3;
  if (['under', 'below', 'max', 'maximum', 'hasta', 'ate'].includes(t))
    return 1;
  return 0;
}

function currencyScopeToken(token: string | undefined): BudgetScope | null {
  if (!token) return null;
  const compact = token.replace(/\./g, '');
  if (
    compact === '$' ||
    compact === 'usd' ||
    compact === 'us$' ||
    compact === 'u$s'
  ) {
    return 'usd';
  }
  if (
    compact === 'ars' ||
    compact === 'brl' ||
    compact === 'aed' ||
    compact === 'mxn' ||
    compact === 'eur' ||
    compact === 'r$'
  ) {
    return 'workspace_or_usd';
  }
  return null;
}

function parseBudgetAmountToken(
  token: string | undefined,
  opts: { allowBareNumber: boolean; scopeHint: BudgetScope | null },
): { amount: number; scope: BudgetScope } | null {
  if (!token) return null;
  const lower = token.toLowerCase();
  const isBrazilianReal = lower.startsWith('r$');
  const hasUsdMarker =
    !isBrazilianReal &&
    (lower.includes('$') ||
      lower.includes('usd') ||
      lower.includes('us$') ||
      lower.includes('u$s'));
  const hasNativeMarker =
    isBrazilianReal || /^(ars|brl|aed|mxn|eur)/.test(lower);
  const m = lower
    .replace(/usd|u\$s|us\$|ars|brl|aed|mxn|eur|r\$|\$/g, '')
    // "250.000" and "250,000" are thousands; "1.5m" and "1,5m" are not.
    .replace(/[.,](?=\d{3}(?!\d))/g, '')
    .replace(',', '.')
    .match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return null;
  const hasSuffix = m[2] === 'k' || m[2] === 'm';
  if (!opts.allowBareNumber && !hasUsdMarker && !hasNativeMarker && !hasSuffix)
    return null;
  let amount = parseFloat(m[1]!);
  if (m[2] === 'k') amount *= 1_000;
  else if (m[2] === 'm') amount *= 1_000_000;
  if (amount < 1000) return null;
  return {
    amount: Math.round(amount),
    scope: hasUsdMarker ? 'usd' : (opts.scopeHint ?? 'workspace_or_usd'),
  };
}

function parseBudgetCriterionAt(
  tokens: string[],
  i: number,
): { criterion: ParsedBudgetCriterion; consumed: number } | null {
  const comparatorLen = budgetComparatorLength(tokens, i);
  const comparator: BudgetComparator = comparatorLen > 0 ? 'lte' : 'around';
  let j = i + comparatorLen;
  while (tokens[j] === 'de' || tokens[j] === 'than' || tokens[j] === 'to') j++;

  const scopeHint = currencyScopeToken(tokens[j]);
  if (scopeHint) j++;

  const parsed = parseBudgetAmountToken(tokens[j], {
    allowBareNumber: comparator === 'lte' || scopeHint !== null,
    scopeHint,
  });
  if (!parsed) return null;

  return {
    criterion: {
      amount: parsed.amount,
      comparator,
      scope: parsed.scope,
    },
    consumed: j - i + 1,
  };
}

function parseBedsCriterionAt(
  tokens: string[],
  i: number,
): { beds: number; consumed: number } | null {
  const token = tokens[i];
  if (!token) return null;
  const compact = token.match(/^(\d+)([a-z]+)$/);
  if (compact && BED_WORDS.has(compact[2]!)) {
    return { beds: parseInt(compact[1]!, 10), consumed: 1 };
  }
  const next = tokens[i + 1];
  if (/^\d+$/.test(token) && next && BED_WORDS.has(next)) {
    return { beds: parseInt(token, 10), consumed: 2 };
  }
  return null;
}

export function parseLeadSearchQuery(q: string): ParsedLeadSearchQuery {
  const phoneDigits = phoneSearchDigits(q);
  if (phoneDigits) return { beds: [], budgets: [], textTokens: [phoneDigits] };

  const tokens = tokenizeLeadSearch(q);
  // Only symbols, e.g. an emoji: search for them as typed instead of
  // dropping the search and listing everyone.
  if (tokens.length === 0 && q.trim()) {
    return { beds: [], budgets: [], textTokens: [foldSearchText(q.trim())] };
  }
  const parsed: ParsedLeadSearchQuery = {
    beds: [],
    budgets: [],
    textTokens: [],
  };

  for (let i = 0; i < tokens.length; i++) {
    const budget = parseBudgetCriterionAt(tokens, i);
    if (budget) {
      parsed.budgets.push(budget.criterion);
      i += budget.consumed - 1;
      continue;
    }

    const beds = parseBedsCriterionAt(tokens, i);
    if (beds) {
      parsed.beds.push(beds.beds);
      i += beds.consumed - 1;
      continue;
    }

    const token = tokens[i]!;
    if (
      SEARCH_STOPWORDS.has(token) ||
      BUDGET_COMPARATOR_STOPWORDS.has(token) ||
      currencyScopeToken(token)
    ) {
      continue;
    }
    if (!parsed.textTokens.includes(token)) parsed.textTokens.push(token);
  }

  return parsed;
}

function budgetSearchCondition(
  criterion: ParsedBudgetCriterion,
  workspaceCurrency: string | null | undefined,
) {
  const range = (expr: ReturnType<typeof safeJsonNumeric>) => {
    if (criterion.comparator === 'lte')
      return sql`${expr} <= ${criterion.amount}`;
    const lo = Math.round(criterion.amount * 0.9);
    const hi = Math.round(criterion.amount * 1.1);
    return sql`${expr} BETWEEN ${lo} AND ${hi}`;
  };

  const usdCond = range(safeJsonNumeric('budgetMaxUsd'));
  if (criterion.scope === 'usd') return usdCond;

  const code = workspaceCurrency?.toUpperCase();
  if (code && code !== 'USD') {
    const nativeCond = sql`(upper(${leads.preferences}->>'budgetCurrency') = ${code} AND ${range(safeJsonNumeric('budgetNativeMax'))})`;
    return sql`(${usdCond} OR ${nativeCond})`;
  }
  return usdCond;
}

export async function upsertLead(input: UpsertLeadInput): Promise<Lead> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    const now = new Date();
    const [conversation] = input.conversationId
      ? await tx
          .select({ userId: conversations.userId, orgId: conversations.orgId })
          .from(conversations)
          .where(eq(conversations.id, input.conversationId))
          .limit(1)
      : [];
    if (conversation && conversation.userId !== input.userId) {
      throw new Error('conversation not owned by lead agent');
    }
    const scope = await resolveWorkspaceScope(input.userId, tx);
    const orgId = conversation ? conversation.orgId : workspaceOrgId(scope);
    await lockBuyers(tx, { orgId, userId: input.userId });
    const identity =
      orgId === null
        ? and(eq(leads.userId, input.userId), sql`${leads.orgId} IS NULL`)
        : and(eq(leads.userId, input.userId), eq(leads.orgId, orgId));
    // LE-2: read-then-merge so a follow-up extraction never erases a known
    // field or downgrades a qualified lead (mirrors wa-runner upsertLeadRow).
    const [matched] = await tx
      .select()
      .from(leads)
      .where(and(identity, eq(leads.buyerJid, input.buyerJid)))
      .limit(1);
    const existing = matched && (await followMergedLead(tx, matched));
    if (existing && existing.userId !== input.userId) {
      throw new AssignedRecordCollisionError('lead', input.buyerJid);
    }
    if (!existing && orgId !== null) {
      const [sameTeamLead] = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(
          and(eq(leads.orgId, orgId), eq(leads.buyerJid, input.buyerJid)),
        )
        .limit(1);
      if (sameTeamLead) {
        throw new AssignedRecordCollisionError('lead', input.buyerJid);
      }
    }
    const mergedPrefs = existing
      ? mergeImportedPreferences(existing.preferences, input.preferences)
      : input.preferences;
    const mergedState: 'soft' | 'qualified' =
      existing?.state === 'qualified' ? 'qualified' : input.state;
    // lastMessageAt is left alone: importing a contact is not a message from
    // them, and stamping it would label a whole address book "Hot".
    if (existing) {
      const [updated] = await tx
        .update(leads)
        .set({
          preferences: mergedPrefs,
          state: mergedState,
          // An import carries no thread; keep the one the lead already has.
          conversationId: input.conversationId ?? existing.conversationId,
          lastUpdatedAt: now,
        })
        .where(eq(leads.id, existing.id))
        .returning();
      if (!updated) throw new Error('upsertLead update returned no row');
      return updated;
    }

    const [created] = await tx
      .insert(leads)
      .values({
        userId: input.userId,
        orgId,
        conversationId: input.conversationId,
        buyerJid: input.buyerJid,
        preferences: mergedPrefs,
        state: mergedState,
        lastUpdatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;

    const [raceRow] = await tx
      .select()
      .from(leads)
      .where(and(identity, eq(leads.buyerJid, input.buyerJid)))
      .limit(1);
    const winner = raceRow && (await followMergedLead(tx, raceRow));
    if (!winner || winner.userId !== input.userId) {
      if (orgId !== null) {
        throw new AssignedRecordCollisionError('lead', input.buyerJid);
      }
      throw new Error('upsertLead conflict produced no assigned row');
    }
    const [updated] = await tx
      .update(leads)
      .set({
        preferences: mergeImportedPreferences(
          winner.preferences,
          input.preferences,
        ),
        state: winner.state === 'qualified' ? 'qualified' : input.state,
        conversationId: input.conversationId ?? winner.conversationId,
        lastUpdatedAt: now,
      })
      .where(eq(leads.id, winner.id))
      .returning();
    if (!updated) throw new Error('upsertLead race update returned no row');
    return updated;
  });
}

/**
 * `mergePreferences` never touches `agentNotes`, because AI extraction must not.
 * Notes the agent imports are their own, so append those to the existing ones.
 */
function mergeImportedPreferences(
  existing: LeadPreferences,
  incoming: LeadPreferences,
): LeadPreferences {
  const merged = mergePreferences(existing, incoming);
  if (incoming.name) merged.name = incoming.name;
  const added = incoming.agentNotes?.trim();
  const current = existing.agentNotes?.trim() ?? '';
  if (added && !current.includes(added)) {
    merged.agentNotes = [current, added].filter(Boolean).join('\n').slice(0, 4000);
  }
  return merged;
}

async function leadScopePredicate(userId: string) {
  const scope = await resolveWorkspaceScope(userId);
  if (scope.kind === 'personal') {
    return { scope, predicate: leadVisibilityPredicate(scope, { leadVisibility: 'org' }, leads) };
  }
  const [org] = await db
    .select({
      leadVisibility: organizations.leadVisibility,
    })
    .from(organizations)
    .where(eq(organizations.id, scope.orgId));
  const leadVisibility = org?.leadVisibility === 'assigned' ? 'assigned' : 'org';
  return {
    scope,
    predicate: leadVisibilityPredicate(scope, { leadVisibility }, leads),
  };
}

export async function queryLeads(
  userId: string,
  args: QueryLeadsArgs,
): Promise<LeadPage> {
  const { predicate } = await leadScopePredicate(userId);
  const conds = [predicate];
  // Exclude merge tombstones: a merged lead is reachable only by following
  // merged_into_lead_id from an old bookmark (see getLead).
  conds.push(sql`${leads.mergedIntoLeadId} IS NULL`);
  // Exclude leads originating from the onboarding sample listing — they're a
  // demo artifact, not a real CRM lead (mirrors the search palette). The join
  // is a leftJoin so listings.isSample is NULL for leads with no conversation
  // or whose conversation has no listing; `IS NOT TRUE` keeps those visible and
  // drops only the rows that point at an actual sample listing.
  conds.push(sql`${listings.isSample} IS NOT TRUE`);
  // Budget sort expression for this workspace (native-aware when non-USD).
  const budgetExpr = budgetSortExpr(args.workspaceCurrency);

  // ---- Filters (LS-3) ----
  if (args.filters.state) conds.push(eq(leads.state, args.filters.state));
  if (args.filters.stage) conds.push(eq(leads.stage, args.filters.stage));
  // Default: hide sleeping leads. Opt in with filters.dormant = true.
  conds.push(
    args.filters.dormant
      ? sql`${leads.dormantAt} IS NOT NULL`
      : sql`${leads.dormantAt} IS NULL`,
  );
  if (args.filters.hasBudget) {
    // The OR must be wrapped in its own parens: drizzle's and() joins conditions
    // with ' and ' and parenthesizes only the whole group, NOT each operand. An
    // unparenthesized OR here would let AND bind tighter than OR and detach the
    // userId scope from the right branch — a cross-tenant leak.
    conds.push(
      sql`((${leads.preferences}->>'budgetMaxUsd') IS NOT NULL OR (${leads.preferences}->>'budgetNativeMax') IS NOT NULL)`,
    );
  }
  if (typeof args.filters.beds === 'number') {
    conds.push(jsonEqInt('beds', args.filters.beds));
  }
  if (args.filters.sourceListing) {
    conds.push(eq(conversations.listingId, args.filters.sourceListing));
  }
  if (args.filters.temperature) {
    const now = Date.now();
    // ISO strings + ::timestamptz cast: the postgres driver does not bind a raw
    // Date inside a sql template (mirrors the cursor comparison below).
    const hotEdge = new Date(now - HOT_THRESHOLD_MS).toISOString();
    const warmEdge = new Date(now - WARM_THRESHOLD_MS).toISOString();
    // leadTemperature() (the pill) returns 'cold' whenever lastMessageAt is
    // null, so the hot/warm branches must require a non-null lastMessageAt to
    // match the pill — coalescing onto lastUpdatedAt would mis-classify
    // null-lastMessageAt leads (web-form / freshly created) as hot/warm.
    if (args.filters.temperature === 'hot') {
      conds.push(
        sql`${leads.lastMessageAt} IS NOT NULL AND ${recencyExpr} >= ${hotEdge}::timestamptz`,
      );
    } else if (args.filters.temperature === 'warm') {
      conds.push(
        sql`${leads.lastMessageAt} IS NOT NULL AND ${recencyExpr} >= ${warmEdge}::timestamptz AND ${recencyExpr} < ${hotEdge}::timestamptz`,
      );
    } else {
      // cold: null lastMessageAt OR older than the WARM window
      conds.push(
        sql`(${leads.lastMessageAt} IS NULL OR ${recencyExpr} < ${warmEdge}::timestamptz)`,
      );
    }
  }

  // ---- Search parser (LS-2) ----
  const search = parseLeadSearchQuery(args.q);
  for (const beds of search.beds) {
    conds.push(jsonEqInt('beds', beds));
  }
  for (const budget of search.budgets) {
    conds.push(budgetSearchCondition(budget, args.workspaceCurrency));
  }
  for (const token of search.textTokens) {
    conds.push(
      or(
        containsFolded(leads.buyerJid, token),
        containsFolded(leadBuyerName, token),
        containsFolded(
          sql`regexp_replace(${leads.preferences}->>'phone', '\\D', '', 'g')`,
          token,
        ),
        ...['neighborhoods', 'notes', 'agentNotes'].map((key) =>
          containsFolded(sql`(${leads.preferences}->>${key})`, token),
        ),
      )!,
    );
  }

  // ---- Cursor (LS-7) ----
  if (args.cursor) {
    if (args.sort === 'budget') {
      // Budget sort is `budgetExpr DESC NULLS LAST, id DESC`. The cursor must
      // keyset over BOTH the non-null tier and the trailing null tier, or
      // null-budget rows (the common case — most leads have no budget) become
      // unreachable past page 1. An empty cursor.value encodes a null-budget
      // boundary row; a numeric value encodes a non-null boundary.
      if (args.cursor.value === '') {
        // Boundary row had a null budget: only the trailing null tier remains,
        // tiebroken by id.
        conds.push(
          sql`(${budgetExpr} IS NULL AND ${leads.id} < ${args.cursor.id}::uuid)`,
        );
      } else {
        // Boundary row had a non-null budget: rows after it are either a
        // strictly-lower budget, the same budget with a smaller id, or any
        // null-budget row (nulls sort last).
        conds.push(
          sql`(${budgetExpr} < ${args.cursor.value}::numeric OR (${budgetExpr} = ${args.cursor.value}::numeric AND ${leads.id} < ${args.cursor.id}::uuid) OR ${budgetExpr} IS NULL)`,
        );
      }
    } else {
      conds.push(
        sql`(${recencyExpr} < ${args.cursor.value}::timestamptz OR (${recencyExpr} = ${args.cursor.value}::timestamptz AND ${leads.id} < ${args.cursor.id}::uuid))`,
      );
    }
  }

  // Budget orderBy tiebreaks on id ONLY (not recency) so it lines up exactly
  // with the budget cursor's keyset, which carries id but no recency component.
  const orderBy =
    args.sort === 'budget'
      ? [sql`${budgetExpr} DESC NULLS LAST`, desc(leads.id)]
      : [desc(recencyExpr), desc(leads.id)];

  const rows = await db
    .select({
      lead: leads,
      buyerName: leadBuyerName,
    })
    .from(leads)
    .leftJoin(conversations, eq(conversations.id, leads.conversationId))
    .leftJoin(listings, eq(listings.id, conversations.listingId))
    .where(and(...conds))
    .orderBy(...orderBy)
    .limit(PAGE_SIZE + 1);

  const mapped: LeadRow[] = rows.map((r) => ({
    ...r.lead,
    buyerName: r.buyerName ?? null,
  }));
  let nextCursor: LeadCursor | null = null;
  if (mapped.length > PAGE_SIZE) {
    mapped.pop();
    const last = mapped[PAGE_SIZE - 1]!;
    if (args.sort === 'budget') {
      // Emit '' for a null-budget boundary so the next page's cursor branch
      // keysets into the trailing null tier instead of comparing against a
      // bogus 0 (which matched nothing and stranded the remaining null rows).
      // budgetSortValue mirrors budgetSortExpr so the cursor and orderBy agree
      // on which budget column ranks this lead.
      const budgetVal = budgetSortValue(
        last.preferences,
        args.workspaceCurrency,
      );
      nextCursor = {
        value: budgetVal != null ? String(budgetVal) : '',
        id: last.id,
      };
    } else {
      const ts = last.lastMessageAt ?? last.lastUpdatedAt;
      nextCursor = { value: ts.toISOString(), id: last.id };
    }
  }
  return { rows: mapped, nextCursor };
}

/**
 * Workspace lead total, using the SAME joins and sample exclusion as
 * queryLeads. The leads page used to count with the scope predicate alone, so
 * an account whose only leads came from the onboarding sample listing rendered
 * filter chips and a non-zero total over an empty list.
 */
export async function countLeads(userId: string): Promise<number> {
  const { predicate } = await leadScopePredicate(userId);
  const [row] = await db
    .select({ value: count() })
    .from(leads)
    .leftJoin(conversations, eq(conversations.id, leads.conversationId))
    .leftJoin(listings, eq(listings.id, conversations.listingId))
    .where(
      and(
        predicate,
        sql`${leads.mergedIntoLeadId} IS NULL`,
        sql`${listings.isSample} IS NOT TRUE`,
      ),
    );
  return row?.value ?? 0;
}

export async function getLead(
  userId: string,
  leadId: string,
): Promise<LeadRow | null> {
  const { predicate } = await leadScopePredicate(userId);
  const [row] = await db
    .select({ lead: leads, buyerName: leadBuyerName })
    .from(leads)
    .leftJoin(conversations, eq(conversations.id, leads.conversationId))
    .where(and(eq(leads.id, leadId), predicate));
  if (!row) return null;
  // Follow a merge tombstone so an old bookmark lands on the survivor.
  if (row.lead.mergedIntoLeadId) {
    return getLead(userId, row.lead.mergedIntoLeadId);
  }
  return { ...row.lead, buyerName: row.buyerName ?? null };
}

export async function deleteLead(
  userId: string,
  leadId: string,
): Promise<void> {
  const scope = await resolveWorkspaceScope(userId);
  // The duplicates merged into it go too: without the lead they point to, they
  // would show up again as open leads.
  await db.execute(sql`
    WITH RECURSIVE gone AS (
      SELECT ${leads.id} AS id FROM ${leads}
      WHERE ${and(eq(leads.id, leadId), actorRecordPredicate(scope, leads))}
      UNION
      SELECT dup.id FROM ${leads} AS dup JOIN gone ON dup.merged_into_lead_id = gone.id
    )
    DELETE FROM ${leads} WHERE ${leads.id} IN (SELECT id FROM gone)
  `);
}

/**
 * Count of messages for a lead's conversation. Returns 0 when the lead
 * has no linked conversation. Used by the lead detail metadata strip.
 */
export async function getLeadMessageCount(
  conversationId: string | null,
): Promise<number> {
  if (!conversationId) return 0;
  const [row] = await db
    .select({ value: count() })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), visibleMessageSql()));
  return row?.value ?? 0;
}

/** Per-lead enrichment used by the leads list: the originating listing's
 * address (the conversation's listing_id) and the most recent message
 * text + direction. Returns a Map keyed by leadId so the page can merge
 * without re-querying. One round-trip per join via a CTE-ish DISTINCT ON
 * pattern.
 */
export interface LeadEnrichment {
  sourceListingId: string | null;
  sourceListingLabel: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: string | null;
  /** aiMeta from the most recent message row — used by the leads page to
   *  distinguish AI outbound messages from human-agent sends so the preview
   *  can be labeled "Realtor AI:" instead of "You:". */
  lastMessageAiMeta: Record<string, unknown> | null;
  lastMessageWaId: string | null;
  /** False without a thread, or when it is a teammate's and the workspace
   *  shows conversations to the assigned agent only. */
  canOpenConversation: boolean;
}

export async function getLeadEnrichments(
  userId: string,
  leadList: Lead[],
): Promise<Map<string, LeadEnrichment>> {
  const out = new Map<string, LeadEnrichment>();
  if (leadList.length === 0) return out;

  const convIds = leadList
    .map((l) => l.conversationId)
    .filter((id): id is string => id != null);

  const visible = await visibleConversationsPredicate(
    await resolveWorkspaceScope(userId),
  );

  // Source listing per conversation
  const sourceRows =
    convIds.length === 0
      ? []
      : await db
          .select({
            conversationId: conversations.id,
            listingId: conversations.listingId,
            title: listings.title,
            addressPublicPart: listings.addressPublicPart,
            addressFull: listings.addressFull,
            visible: sql<boolean>`${visible}`,
          })
          .from(conversations)
          .leftJoin(listings, eq(listings.id, conversations.listingId))
          .where(inArray(conversations.id, convIds));
  const visibleConvIds = sourceRows
    .filter((r) => r.visible)
    .map((r) => r.conversationId);
  const sourceByConv = new Map<
    string,
    { id: string | null; label: string | null }
  >();
  for (const r of sourceRows) {
    sourceByConv.set(r.conversationId, {
      id: r.listingId,
      label: listingLabel(r),
    });
  }

  // Most recent message per conversation
  const previewRows =
    visibleConvIds.length === 0
      ? []
      : await db
          .selectDistinctOn([messages.conversationId], {
            conversationId: messages.conversationId,
            bodyText: messages.bodyText,
            direction: messages.direction,
            waMessageId: messages.waMessageId,
            aiMeta: messages.aiMeta,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .where(
            and(
              inArray(messages.conversationId, visibleConvIds),
              visibleMessageSql(),
            ),
          )
          .orderBy(messages.conversationId, desc(messages.createdAt));
  const previewByConv = new Map<
    string,
    {
      bodyText: string | null;
      direction: string;
      waMessageId: string | null;
      aiMeta: Record<string, unknown> | null;
    }
  >();
  for (const p of previewRows) {
    previewByConv.set(p.conversationId, {
      bodyText: p.bodyText,
      direction: p.direction,
      waMessageId: p.waMessageId,
      aiMeta: (p.aiMeta as Record<string, unknown> | null) ?? null,
    });
  }

  for (const lead of leadList) {
    const src = lead.conversationId
      ? sourceByConv.get(lead.conversationId)
      : null;
    const prev = lead.conversationId
      ? previewByConv.get(lead.conversationId)
      : null;
    out.set(lead.id, {
      canOpenConversation:
        lead.conversationId != null &&
        visibleConvIds.includes(lead.conversationId),
      sourceListingId: src?.id ?? null,
      sourceListingLabel: src?.label ?? null,
      lastMessagePreview: prev?.bodyText ?? null,
      lastMessageDirection: prev?.direction ?? null,
      lastMessageAiMeta: prev?.aiMeta ?? null,
      lastMessageWaId: prev?.waMessageId ?? null,
    });
  }
  return out;
}
