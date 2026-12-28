import { NextResponse } from 'next/server';
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  visibleConversationsPredicate,
  conversations,
  db,
  listings,
  messages,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { visibleMessageSql } from '@reeltor/db/message-kind';
import { ensureUser } from '@/lib/ensure-user';
import { handleApiError } from '@/lib/api';
import { checkRateLimit } from '@/lib/rate-limit';
import { formatBuyerPhone } from '@/lib/lead-temperature';
import { CSV_BOM, csvDate, escapeCsv } from '@/lib/csv';
import { getTranslations } from 'next-intl/server';
import { defaultLocale } from '@reeltor/i18n';

export const runtime = 'nodejs';

const RL_LIMIT = 4;
const RL_WINDOW_S = 60;

export async function GET() {
  try {
    const user = await ensureUser();
    const rl = await checkRateLimit(
      `me-export-conversations-csv:${user.id}`,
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
        conversationId: conversations.id,
        buyerName: conversations.buyerName,
        buyerJid: conversations.buyerJid,
        mode: conversations.mode,
        listingTitle: sql<string | null>`COALESCE(${listings.title}, ${listings.addressPublicPart}, ${listings.addressFull})`,
        messageTimestamp: messages.createdAt,
        direction: messages.direction,
        bodyText: messages.bodyText,
      })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .leftJoin(listings, eq(conversations.listingId, listings.id))
      .where(and(await visibleConversationsPredicate(scope), visibleMessageSql()))
      .orderBy(asc(conversations.id), asc(messages.createdAt));

    // Localize headers to the agent's UI language (see leads.csv route).
    const tCsv = await getTranslations({
      locale: user.locale ?? defaultLocale,
      namespace: 'csv.conversations',
    });
    const tMode = await getTranslations({
      locale: user.locale ?? defaultLocale,
      namespace: 'inbox.mode',
    });
    const header = [
      tCsv('conversationId'),
      tCsv('buyerName'),
      tCsv('buyerPhone'),
      tCsv('listing'),
      tCsv('mode'),
      tCsv('timestamp'),
      tCsv('direction'),
      tCsv('message'),
    ];

    const csvRows = rows.map((r) =>
      [
        r.conversationId,
        r.buyerName,
        formatBuyerPhone(r.buyerJid),
        r.listingTitle,
        tMode(r.mode),
        csvDate(r.messageTimestamp, profile?.timezone),
        tCsv(`directionValue.${r.direction}`),
        r.bodyText,
      ]
        .map(escapeCsv)
        .join(','),
    );

    const csv = CSV_BOM + header.map(escapeCsv).join(',') + '\n' + csvRows.join('\n');
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="reeltor-conversations-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
