import { eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { agentProfile, db, resolveWorkspaceScope } from '@reeltor/db';
import { noShowStats } from '@reeltor/scheduling';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { agendaWindow, loadAgenda } from '@/lib/agenda';
import { AgendaView } from './AgendaView';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('agenda') };
}

export default async function AgendaPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ mode?: string; anchor?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const user = await ensureUser();
  const [profileRows, scope] = await Promise.all([
    db
      .select({ tz: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
    resolveWorkspaceScope(user.id),
  ]);
  const timezone = profileRows[0]?.tz ?? 'UTC';
  const mode: 'week' | 'day' = sp.mode === 'day' ? 'day' : 'week';
  // An unparsable ?anchor= must not 500 the page; fall back to now.
  const parsedAnchor = sp.anchor ? new Date(sp.anchor) : new Date();
  const anchor = Number.isNaN(parsedAnchor.getTime()) ? new Date() : parsedAnchor;
  const window = agendaWindow({
    anchor,
    timezone,
    days: mode === 'day' ? 1 : 7,
  });
  const [rows, noShow] = await Promise.all([
    loadAgenda(scope, window),
    // 90 days is long enough to be meaningful and short enough to reflect how
    // the agent is working now.
    noShowStats(scope, new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)),
  ]);

  return (
    <AgendaView
      locale={locale}
      timezone={timezone}
      mode={mode}
      anchorIso={window.start.toISOString()}
      dayStartsIso={window.dayStartsIso}
      noShow={noShow}
      viewings={rows.map((v) => ({
        id: v.id,
        startAtIso: v.startAt.toISOString(),
        endAtIso: v.endAt.toISOString(),
        status: v.status,
        outcome: v.outcome,
        buyerName: v.buyerName,
        listingLabel: v.listingLabel,
        conversationId: v.conversationId,
      }))}
    />
  );
}
