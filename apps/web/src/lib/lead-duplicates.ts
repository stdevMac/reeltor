import { leadBuyerName } from './lead-buyer-name';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import {
  visibleLeadsPredicate,
  conversations,
  db,
  leads,
  resolveWorkspaceScope,
  type LeadPreferences,
} from '@reeltor/db';

export interface DuplicateLeadLike {
  id: string;
  buyerJid: string;
  buyerName: string | null;
  preferences: LeadPreferences | Record<string, unknown> | null;
}

export interface DuplicateKeys {
  phones: string[];
  name: string | null;
}

/** Digits-only phone extraction. Ignores synthetic web: JIDs. */
export function phoneDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

function normalizeName(name: string | null | undefined): string | null {
  if (!name) return null;
  const collapsed = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > 0 ? collapsed : null;
}

/**
 * Keys used to propose duplicates. A WhatsApp lead is keyed on the phone
 * digits of its buyerJid; a web lead is keyed on preferences.phone (never on
 * the synthetic web: UUID).
 */
export function duplicateKeys(lead: DuplicateLeadLike): DuplicateKeys {
  const phones = new Set<string>();
  if (!lead.buyerJid.startsWith('web:')) {
    const fromJid = phoneDigits(lead.buyerJid.split('@')[0] ?? '');
    if (fromJid) phones.add(fromJid);
  }
  const prefs = (lead.preferences ?? {}) as LeadPreferences;
  const fromPrefs = phoneDigits(prefs.phone ?? null);
  if (fromPrefs) phones.add(fromPrefs);

  return {
    phones: [...phones],
    name: normalizeName(lead.buyerName),
  };
}

export interface DuplicateScore {
  score: number;
  reason: 'phone' | 'name_neighborhood' | 'none';
}

/**
 * Score a candidate pair. 100 = certain phone match; 60 = identical normalized
 * name plus an overlapping neighborhood; 0 = no suggestion.
 */
export function scoreDuplicatePair(
  a: DuplicateLeadLike,
  b: DuplicateLeadLike,
): DuplicateScore {
  if (a.id === b.id) return { score: 0, reason: 'none' };
  const ka = duplicateKeys(a);
  const kb = duplicateKeys(b);

  for (const p of ka.phones) {
    if (kb.phones.includes(p)) {
      return { score: 100, reason: 'phone' };
    }
  }

  if (ka.name && kb.name && ka.name === kb.name) {
    const prefsA = (a.preferences ?? {}) as LeadPreferences;
    const prefsB = (b.preferences ?? {}) as LeadPreferences;
    const neighborhoodsA = new Set(
      (prefsA.neighborhoods ?? []).map((n) => n.toLowerCase()),
    );
    const overlap = (prefsB.neighborhoods ?? []).some((n) =>
      neighborhoodsA.has(n.toLowerCase()),
    );
    if (overlap) {
      return { score: 60, reason: 'name_neighborhood' };
    }
    // Name-only is a weak suggestion so the agent can still review it.
    return { score: 40, reason: 'name_neighborhood' };
  }

  return { score: 0, reason: 'none' };
}

/**
 * Scoped candidate lookup for the lead detail merge panel. Never crosses
 * workspaces. Excludes the subject lead and any already-tombstoned rows.
 */
export async function findDuplicateCandidates(
  userId: string,
  leadId: string,
  limit = 10,
): Promise<
  Array<{
    id: string;
    buyerJid: string;
    buyerName: string | null;
    preferences: LeadPreferences;
    score: number;
    reason: DuplicateScore['reason'];
  }>
> {
  const scope = await resolveWorkspaceScope(userId);
  const [subject] = await db
    .select({
      id: leads.id,
      buyerJid: leads.buyerJid,
      preferences: leads.preferences,
      buyerName: leadBuyerName,
    })
    .from(leads)
    .leftJoin(conversations, eq(conversations.id, leads.conversationId))
    .where(
      and(
        eq(leads.id, leadId),
        await visibleLeadsPredicate(scope),
        sql`${leads.mergedIntoLeadId} IS NULL`,
      ),
    );
  if (!subject) return [];

  const subjectLike: DuplicateLeadLike = {
    id: subject.id,
    buyerJid: subject.buyerJid,
    buyerName: subject.buyerName ?? null,
    preferences: subject.preferences,
  };

  const { phones, name } = duplicateKeys(subjectLike);
  const phoneMatches =
    phones.length > 0
      ? sql`(
          (${leads.buyerJid} NOT LIKE 'web:%'
            AND regexp_replace(split_part(${leads.buyerJid}, '@', 1), '\\D', '', 'g') IN ${phones})
          OR regexp_replace(COALESCE(${leads.preferences}->>'phone', ''), '\\D', '', 'g') IN ${phones}
        )`
      : sql`false`;
  // The same steps as normalizeName.
  const nameMatches = name
    ? sql`trim(regexp_replace(lower(regexp_replace(normalize(${leadBuyerName}, NFD), '[\\u0300-\\u036f]', '', 'g')), '\\s+', ' ', 'g')) = ${name}`
    : sql`false`;

  const candidates = await db
    .select({
      id: leads.id,
      buyerJid: leads.buyerJid,
      preferences: leads.preferences,
      buyerName: leadBuyerName,
    })
    .from(leads)
    .leftJoin(conversations, eq(conversations.id, leads.conversationId))
    .where(
      and(
        await visibleLeadsPredicate(scope),
        ne(leads.id, leadId),
        sql`${leads.mergedIntoLeadId} IS NULL`,
        sql`(${phoneMatches} OR ${nameMatches})`,
      ),
    )
    // PostgreSQL refuses to order by a constant.
    .orderBy(...(phones.length > 0 ? [sql`${phoneMatches} DESC`] : []), desc(leads.lastUpdatedAt))
    .limit(200);

  const scored = candidates
    .map((c) => {
      const like: DuplicateLeadLike = {
        id: c.id,
        buyerJid: c.buyerJid,
        buyerName: c.buyerName ?? null,
        preferences: c.preferences,
      };
      const result = scoreDuplicatePair(subjectLike, like);
      return {
        id: c.id,
        buyerJid: c.buyerJid,
        buyerName: c.buyerName ?? null,
        preferences: c.preferences,
        score: result.score,
        reason: result.reason,
      };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored;
}
