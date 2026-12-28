import { leadBuyerName } from '@/lib/lead-buyer-name';
import { NextResponse } from 'next/server';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import {
  agentProfile,
  visibleLeadsPredicate,
  conversations,
  db,
  leads,
  listings,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { handleApiError } from '@/lib/api';
import { checkRateLimit } from '@/lib/rate-limit';
import { CSV_BOM, csvDate, escapeCsv } from '@/lib/csv';
import { leadBudgetCells } from '@/lib/leads-csv';
import { formatBuyerPhone, formatPrefsPhone } from '@/lib/lead-temperature';
import { getTranslations } from 'next-intl/server';
import { defaultLocale } from '@reeltor/i18n';

export const runtime = 'nodejs';

const RL_LIMIT = 4;
const RL_WINDOW_S = 60;

export async function GET() {
  try {
    const user = await ensureUser();
    const rl = await checkRateLimit(
      `me-export-leads-csv:${user.id}`,
      RL_LIMIT,
      RL_WINDOW_S,
    );
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', retryAfter: rl.retryAfter },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
      );
    }

    const scope = await resolveWorkspaceScope(user.id);
    const [profile] = await db
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id));
    const rows = await db
      .select({
        buyerName: leadBuyerName,
        buyerJid: leads.buyerJid,
        state: leads.state,
        preferences: leads.preferences,
        lastMessageAt: leads.lastMessageAt,
        createdAt: leads.createdAt,
        listingTitle: sql<string | null>`COALESCE(${listings.title}, ${listings.addressPublicPart}, ${listings.addressFull})`,
      })
      .from(leads)
      .leftJoin(conversations, eq(leads.conversationId, conversations.id))
      .leftJoin(listings, eq(conversations.listingId, listings.id))
      .where(
        and(
          await visibleLeadsPredicate(scope),
          isNull(leads.mergedIntoLeadId),
          // Demo-listing threads are not real buyers; the leads page hides them too.
          sql`${listings.isSample} IS NOT TRUE`,
        ),
      )
      .orderBy(asc(leads.lastMessageAt));

    // Localize the column headers to the agent's UI language — a Spanish /
    // Portuguese agent opening this in Excel shouldn't meet English headers.
    const tCsv = await getTranslations({
      locale: user.locale ?? defaultLocale,
      namespace: 'csv.leads',
    });
    const tState = await getTranslations({
      locale: user.locale ?? defaultLocale,
      namespace: 'leads.state',
    });
    const header = [
      tCsv('name'),
      tCsv('phone'),
      tCsv('status'),
      tCsv('budgetNative'),
      tCsv('budget'),
      tCsv('bedrooms'),
      tCsv('neighborhood'),
      tCsv('languages'),
      tCsv('firstContactAt'),
      tCsv('lastContactAt'),
      tCsv('linkedListing'),
    ];

    const csvRows = rows.map((r) => {
      const prefs = (r.preferences ?? {}) as Record<string, unknown>;
      const budget = leadBudgetCells(prefs);
      return [
        r.buyerName,
        formatBuyerPhone(r.buyerJid) ?? formatPrefsPhone(prefs.phone),
        tState(r.state),
        budget.native,
        budget.usd,
        prefs.beds,
        Array.isArray(prefs.neighborhoods)
          ? (prefs.neighborhoods as string[]).join('; ')
          : prefs.neighborhoods,
        Array.isArray(prefs.languages)
          ? (prefs.languages as string[]).join('; ')
          : prefs.languages,
        csvDate(r.createdAt, profile?.timezone),
        csvDate(r.lastMessageAt, profile?.timezone),
        r.listingTitle,
      ]
        .map(escapeCsv)
        .join(',');
    });

    const csv = CSV_BOM + header.map(escapeCsv).join(',') + '\n' + csvRows.join('\n');
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="reeltor-leads-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
