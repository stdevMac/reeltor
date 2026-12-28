'use server';

import { parseAmount } from '@/lib/typed-amount';
import { getAgentProfileByUserId } from '@reeltor/listings';
import { budgetCurrencies, inCurrency, leadBudgetCurrency } from '@/lib/lead-budget';
import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  actorRecordPredicate,
  visibleLeadsPredicate,
  claimLead,
  createNotification,
  db,
  LEAD_STAGES,
  leads,
  mergeLeads,
  reassignLead,
  recordLeadEvent,
  resolveWorkspaceScope,
  setLeadStage,
  type LeadPreferences,
  type LeadStage,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer } from '@/lib/org-context';
import { deleteLead } from '@/lib/leads';
import { addLeadNote } from '@/lib/lead-timeline';
import { rankListingsForLead } from '@reeltor/listings';

/**
 * Update agent-facing notes on a lead. Stored inside the preferences
 * jsonb under `agentNotes` to avoid an additional column / migration.
 * `LeadPreferences.notes` is the AI-extracted buyer quote — we keep
 * those distinct so we never overwrite buyer-provided context.
 */
export async function updateLeadAgentNotesAction(
  locale: string,
  leadId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  // Read-only (role 'viewer') team members cannot edit org leads. Throws
  // ViewerReadOnlyError before any write; no-op for solo/manager/agent.
  await assertNotViewer();
  const scope = await resolveWorkspaceScope(user.id);
  const raw = String(formData.get('agentNotes') ?? '');
  const next = raw.trim().slice(0, 4000);

  const [row] = await db
    .select({ preferences: leads.preferences })
    .from(leads)
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)));
  if (!row) throw new Error('lead_not_found');

  const merged: LeadPreferences = {
    ...row.preferences,
    agentNotes: next.length > 0 ? next : undefined,
  };

  await db
    .update(leads)
    .set({ preferences: merged, lastUpdatedAt: new Date() })
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)));

  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

/** Append a dated, authored note to the lead timeline. */
export async function addLeadNoteAction(
  locale: string,
  leadId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  await addLeadNote(user.id, leadId, String(formData.get('note') ?? ''));
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

/** Note that the agent set this field, or that they emptied it and the AI may fill it again. */
function markedByAgent(prefs: LeadPreferences, field: string, set: boolean): LeadPreferences {
  const { agentSetFields = [], ...rest } = prefs;
  const fields = agentSetFields.filter((f) => f !== field).concat(set ? [field] : []);
  return fields.length > 0 ? { ...rest, agentSetFields: fields } : rest;
}

/** Flip a lead between `soft` and `qualified`. */
export async function updateLeadStateAction(
  locale: string,
  leadId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const scope = await resolveWorkspaceScope(user.id);
  const raw = String(formData.get('state') ?? '');
  if (raw !== 'soft' && raw !== 'qualified') {
    throw new Error('invalid_state');
  }
  const mine = and(eq(leads.id, leadId), actorRecordPredicate(scope, leads));
  const [row] = await db.select({ preferences: leads.preferences }).from(leads).where(mine);
  if (!row) throw new Error('lead_not_found');
  await db
    .update(leads)
    .set({
      state: raw,
      // The AI would qualify it again from the same chat.
      preferences: markedByAgent(row.preferences, 'state', raw === 'soft'),
      lastUpdatedAt: new Date(),
    })
    .where(mine);

  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

/**
 * Human pipeline stage move. Requires a free-text reason so the timeline
 * always explains why the buyer moved.
 */
export async function updateLeadStageStageAction(
  locale: string,
  leadId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const raw = String(formData.get('stage') ?? '');
  if (!(LEAD_STAGES as readonly string[]).includes(raw)) {
    throw new Error('invalid_stage');
  }
  const scope = await resolveWorkspaceScope(user.id);
  const [owned] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)));
  if (!owned) throw new Error('lead_not_found');
  await setLeadStage({
    leadId,
    toStage: raw as LeadStage,
    reason: String(formData.get('reason') ?? '').trim().slice(0, 500),
    actorUserId: user.id,
  });
  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

const NUMERIC_PREF_FIELDS = new Set([
  'beds',
  'baths',
  'budgetMinUsd',
  'budgetMaxUsd',
  // Native-currency budget (whole units, e.g. ARS/BRL/AED). Editable so a
  // non-USD buyer's budget isn't read-only / mislabeled as USD (FIX 3).
  'budgetNativeMin',
  'budgetNativeMax',
]);
// Native budgets are quoted in whole currency units, so an ARS/BRL ceiling can
// run into the billions — well past the USD cap. Bound them generously but
// finitely (1e12) to reject garbage without rejecting a real ARS budget.
const NATIVE_BUDGET_FIELDS = new Set(['budgetNativeMin', 'budgetNativeMax']);
const TEXT_PREF_FIELDS = new Set(['timeline', 'financing']);

/**
 * Edit a single field on the AI-extracted preferences. Splits
 * `neighborhoods` on commas; numeric fields are parsed + bounded; text
 * fields trimmed. After write, recompute match scores so the matched-
 * listings panel reflects the agent's correction.
 */
export async function updateLeadPreferencesAction(
  locale: string,
  leadId: string,
  field: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const scope = await resolveWorkspaceScope(user.id);
  const raw = String(formData.get('value') ?? '').trim();

  const [row] = await db
    .select({ preferences: leads.preferences })
    .from(leads)
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)));
  if (!row) throw new Error('lead_not_found');

  let next: LeadPreferences = { ...row.preferences };

  if (NUMERIC_PREF_FIELDS.has(field)) {
    if (raw.length === 0) {
      delete (next as Record<string, unknown>)[field];
    } else {
      const num = field.startsWith('budget')
        ? parseAmount(raw)
        : Number(raw.replace(/[^\d.-]/g, ''));
      const cap = NATIVE_BUDGET_FIELDS.has(field) ? 1_000_000_000_000 : 100_000_000;
      if (!Number.isFinite(num) || num < 0 || num > cap) {
        throw new Error('invalid_value');
      }
      (next as Record<string, unknown>)[field] =
        // 2.5 baths is a normal answer in the US.
        field === 'baths' ? Math.round(num * 2) / 2 : Math.round(num);
      if (NATIVE_BUDGET_FIELDS.has(field)) {
        next.budgetCurrency = leadBudgetCurrency(
          row.preferences,
          (await getAgentProfileByUserId(user.id))?.market,
        );
      }
    }
  } else if (field === 'budgetCurrency') {
    const market = (await getAgentProfileByUserId(user.id))?.market;
    const current = leadBudgetCurrency(row.preferences, market);
    if (!budgetCurrencies(market, current).includes(raw)) throw new Error('invalid_value');
    next = inCurrency(next, current, raw);
  } else if (field === 'neighborhoods') {
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      delete (next as Record<string, unknown>).neighborhoods;
    } else {
      next.neighborhoods = parts.slice(0, 20);
    }
  } else if (TEXT_PREF_FIELDS.has(field)) {
    if (raw.length === 0) {
      delete (next as Record<string, unknown>)[field];
    } else {
      (next as Record<string, unknown>)[field] = raw.slice(0, 80);
    }
  } else {
    throw new Error('unsupported_field');
  }

  if (field.startsWith('budget')) {
    const { budgetNativeMin: _min, budgetNativeMax: _max, ...inUsd } = next;
    // The AI notes a dollar budget twice. The agent sees and edits only one.
    if (leadBudgetCurrency(next, null) === 'USD') next = inUsd;
    const amounts = [next.budgetMinUsd, next.budgetMaxUsd, next.budgetNativeMin, next.budgetNativeMax];
    // Emptied: the buyer's next words may fill it again.
    if (amounts.some((amount) => amount != null)) next.budgetSetByAgent = true;
    else delete next.budgetSetByAgent;
  } else {
    next = markedByAgent(next, field, field in next);
  }

  const [updated] = await db
    .update(leads)
    .set({ preferences: next, lastUpdatedAt: new Date() })
    .where(and(eq(leads.id, leadId), actorRecordPredicate(scope, leads)))
    .returning();

  // Refresh persisted match scores so the matched-listings panel
  // reflects the corrected preferences on next render.
  if (updated) {
    await rankListingsForLead(user.id, updated, { limit: 10, persist: true });
  }

  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

export async function deleteLeadAction(
  locale: string,
  leadId: string,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  await deleteLead(user.id, leadId);
  revalidatePath(`/${locale}/app/leads`);
  redirect(`/${locale}/app/leads`);
}

/**
 * Hand a buyer to another active member. Delegates entirely to reassignLead:
 * pair atomicity and membership checks live there. This action only proves authority and localizes the
 * outcome. Personal workspaces have nobody to assign to.
 */
export async function assignLeadAction(
  locale: string,
  leadId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const scope = await resolveWorkspaceScope(user.id);
  if (scope.kind !== 'organization' || scope.role !== 'manager') {
    throw new Error('forbidden');
  }
  const toUserId = String(formData.get('toUserId') ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(toUserId)) throw new Error('invalid_target');

  await reassignLead({ orgId: scope.orgId, leadId, toUserId });
  await recordLeadEvent({
    leadId,
    kind: 'assignment',
    actorUserId: user.id,
    source: 'agent',
    data: { toUserId },
  });
  if (toUserId !== user.id) {
    await createNotification({
      userId: toUserId,
      orgId: scope.orgId,
      kind: 'lead_assigned',
      data: { leadId },
      dedupeKey: `lead_assigned:${leadId}:${new Date().toISOString()}`,
    });
  }
  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

/**
 * Current assignee marks the lead as claimed so the unclaimed-escalation
 * sweep stops counting it. Only the assignee can claim.
 */
export async function claimLeadAction(
  locale: string,
  leadId: string,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const won = await claimLead({ leadId, userId: user.id });
  if (!won) throw new Error('claim_unavailable');
  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${leadId}`);
}

/**
 * Merge a proposed duplicate into the open lead (the survivor). Both rows must
 * already be visible to the actor's workspace.
 */
export async function mergeLeadAction(
  locale: string,
  survivorId: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  await assertNotViewer();
  const scope = await resolveWorkspaceScope(user.id);
  const mergedId = String(formData.get('mergedId') ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(mergedId)) throw new Error('invalid_target');

  // Managers see the org; agents/personal use their own rows.
  const visibility =
    scope.kind === 'organization' && scope.role === 'manager'
      ? await visibleLeadsPredicate(scope)
      : actorRecordPredicate(scope, leads);

  const [survivor] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, survivorId), visibility));
  const [merged] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(eq(leads.id, mergedId), visibility));
  if (!survivor || !merged) throw new Error('lead_not_found');

  await mergeLeads({
    survivorId,
    mergedId,
    actorUserId: user.id,
  });
  revalidatePath(`/${locale}/app/leads`);
  revalidatePath(`/${locale}/app/leads/${survivorId}`);
  redirect(`/${locale}/app/leads/${survivorId}`);
}
