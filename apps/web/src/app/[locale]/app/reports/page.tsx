import { getTranslations, setRequestLocale } from 'next-intl/server';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listings,
  loadAgentReport,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { AgentReportPanel } from './_components/agent-report-panel';
import { toggleOwnerReportAction } from './_actions';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('reports') };
}

/** Trailing windows the agent can choose. 14 days is the wedge-guarantee window. */
const RANGES = { '14': 14, '30': 30, '90': 90 } as const;

export default async function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ range?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { range } = await searchParams;
  const user = await ensureUser();
  const t = await getTranslations({ locale, namespace: 'reports' });
  const tOwner = await getTranslations({ locale, namespace: 'ownerReport' });

  const days = RANGES[(range ?? '30') as keyof typeof RANGES] ?? 30;
  const until = new Date();
  const since = new Date(until.getTime() - days * 24 * 60 * 60 * 1000);
  const report = await loadAgentReport(user.id, { since, until });

  const scope = await resolveWorkspaceScope(user.id);
  const ownerListings = await db
    .select({
      id: listings.id,
      label: sql<string>`COALESCE(${listings.addressPublicPart}, ${listings.addressFull})`,
      enabled: listings.ownerReportEnabled,
    })
    .from(listings)
    .where(and(actorRecordPredicate(scope, listings), eq(listings.status, 'active')))
    .orderBy(desc(listings.createdAt))
    .limit(50);

  return (
    <section>
      <header className="mb-8">
        <h1 className="font-display text-[26px] font-semibold tracking-tight text-neutral-50">
          {t('title')}
        </h1>
        <p className="mt-1 text-[13.5px] text-neutral-400">{t('subtitle')}</p>
        <nav className="mt-4 flex gap-2" aria-label={t('rangeLabel')}>
          {(['14', '30', '90'] as const).map((r) => (
            <a
              key={r}
              href={`?range=${r}`}
              aria-current={String(days) === String(RANGES[r]) ? 'page' : undefined}
              className={
                'inline-flex min-h-8 items-center rounded-full border px-3 py-1 font-mono text-[11px] uppercase tracking-[0.14em] ' +
                (days === RANGES[r]
                  ? 'border-sand-200/60 text-sand-100'
                  : 'border-white/[0.08] text-neutral-400')
              }
            >
              {t('rangeDays', { days: RANGES[r] })}
            </a>
          ))}
        </nav>
      </header>

      <AgentReportPanel
        locale={locale}
        report={report}
        labels={{
          leadsTitle: t('leadsTitle'),
          leadsTotal: t('leadsTotal'),
          sourceWhatsapp: t('sourceWhatsapp'),
          sourceWeb: t('sourceWeb'),
          sourceDirect: t('sourceDirect'),
          conversionTitle: t('conversionTitle'),
          responseTitle: t('responseTitle'),
          responseAi: t('responseAi'),
          responseHuman: t('responseHuman'),
          noShowTitle: t('noShowTitle'),
          // Template with a literal `{count}` — the panel interpolates it itself.
          noShowSample: t.raw('noShowSample'),
          noData: t('noData'),
          unit: {
            seconds: t.raw('unit.seconds'),
            minutes: t.raw('unit.minutes'),
            hours: t.raw('unit.hours'),
          },
        }}
      />

      <section className="mt-10 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-6">
        <h2 className="font-display text-[16px] font-semibold tracking-tight text-neutral-50">
          {tOwner('optInTitle')}
        </h2>
        <p className="mt-1 max-w-2xl text-[13px] text-neutral-400">{tOwner('optInHint')}</p>
        <ul className="mt-4 space-y-2">
          {ownerListings.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-4">
              <span className="truncate text-[13.5px] text-neutral-200">{l.label}</span>
              <form
                action={async () => {
                  'use server';
                  await toggleOwnerReportAction(locale, l.id, !l.enabled);
                }}
              >
                <button
                  type="submit"
                  aria-pressed={l.enabled}
                  aria-label={`${l.label}: ${l.enabled ? tOwner('optInOn') : tOwner('optInOff')}`}
                  className={
                    'inline-flex min-h-8 items-center gap-2 rounded-full border px-3 py-1 font-mono text-[11px] uppercase tracking-[0.14em] transition ' +
                    (l.enabled
                      ? 'border-sand-300/50 bg-sand-300/[0.10] text-sand-100 hover:bg-sand-300/[0.16]'
                      : 'border-white/[0.12] text-neutral-300 hover:border-white/25 hover:text-neutral-100')
                  }
                >
                  <span
                    aria-hidden="true"
                    className={
                      'h-1.5 w-1.5 rounded-full ' +
                      (l.enabled ? 'bg-sand-200' : 'bg-white/20')
                    }
                  />
                  {l.enabled ? tOwner('optInOn') : tOwner('optInOff')}
                </button>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
