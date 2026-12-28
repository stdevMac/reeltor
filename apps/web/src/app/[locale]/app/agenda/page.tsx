import { eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { agentProfile, db, resolveWorkspaceScope } from '@reeltor/db';
import { getAvailabilityWindows, noShowStats } from '@reeltor/scheduling';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { agendaWindow, loadAgenda } from '@/lib/agenda';
import { buyerIsTold } from '@/lib/buyer-reach';
import { getInstanceConfig } from '@/lib/instance-config';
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
  const instance = await getInstanceConfig().catch(() => null);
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
  const upcomingFrom = new Date(Math.max(window.end.getTime(), Date.now()));
  const [rows, upcoming, hours, noShow] = await Promise.all([
    loadAgenda(scope, window),
    // On a Sunday the week on screen is nearly over: tomorrow's visit, which
    // may still wait for an answer, would otherwise be nowhere on the page.
    loadAgenda(
      scope,
      {
        start: upcomingFrom,
        end: new Date(upcomingFrom.getTime() + 366 * 24 * 60 * 60 * 1000),
        dayStartsIso: [],
      },
      { limit: 3, status: ['pending', 'confirmed'] },
    ),
    getAvailabilityWindows(user.id),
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
      nowIso={new Date().toISOString()}
      dayStartsIso={window.dayStartsIso}
      noShow={noShow}
      hasHours={hours.length > 0}
      upcoming={upcoming.map((v) => ({
        id: v.id,
        startAtIso: v.startAt.toISOString(),
        status: v.status,
        buyerName: v.buyerName,
      }))}
      viewings={rows.map((v) => ({
        id: v.id,
        own: v.userId === user.id && !(scope.kind === 'organization' && scope.role === 'viewer'),
        startAtIso: v.startAt.toISOString(),
        endAtIso: v.endAt.toISOString(),
        status: v.status,
        outcome: v.outcome,
        buyerName: v.buyerName,
        buyerTold: buyerIsTold(v.buyerJid, instance?.capabilities.messaging),
        listingLabel: v.listingLabel,
        conversationId: v.conversationId,
      }))}
    />
  );
}
