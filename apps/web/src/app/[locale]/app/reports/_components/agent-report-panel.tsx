import { durationUnit, type AgentReport } from '@reeltor/db';
import { APP_BADGE, APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export interface AgentReportLabels {
  leadsTitle: string;
  leadsTotal: string;
  sourceWhatsapp: string;
  sourceWeb: string;
  sourceDirect: string;
  conversionTitle: string;
  responseTitle: string;
  responseAi: string;
  responseHuman: string;
  noShowTitle: string;
  noShowSample: string;
  noData: string;
  unit: { seconds: string; minutes: string; hours: string };
}

/**
 * Known channels get a human label; anything else renders VERBATIM. That keeps
 * the surface market-agnostic and future-proof: a new channel needs no branch
 * here and no market-specific mapping.
 */
function sourceLabel(source: string, labels: AgentReportLabels): string {
  if (source === 'whatsapp') return labels.sourceWhatsapp;
  if (source === 'web') return labels.sourceWeb;
  if (source === 'direct') return labels.sourceDirect;
  return source;
}

function fmtInt(n: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale).format(n);
  } catch {
    return String(n);
  }
}

function fmtDuration(seconds: number, labels: AgentReportLabels, locale: string): string {
  const { unit, value } = durationUnit(seconds);
  return labels.unit[unit].replace('{value}', fmtInt(value, locale));
}

function Stat({
  title,
  value,
  hint,
  featured = false,
}: {
  title: string;
  value: string;
  hint?: string;
  featured?: boolean;
}) {
  return (
    <div
      className={
        APP_CARD +
        (featured ? ' border-sand-300/25 bg-sand-300/[0.04]' : '')
      }
    >
      <div className={`${APP_EYEBROW} ${featured ? 'text-sand-200' : 'text-neutral-400'}`}>
        {title}
      </div>
      <div
        className={
          'mt-2 font-display text-3xl font-semibold tracking-tight tabular-nums ' +
          (featured ? 'text-sand-100' : 'text-neutral-50')
        }
      >
        {value}
      </div>
      {hint ? (
        <p className="mt-1.5 text-xs tabular-nums text-neutral-400">{hint}</p>
      ) : null}
    </div>
  );
}

/** Server component: no client JS, no chart library, no external fetch. */
export function AgentReportPanel({
  locale,
  labels,
  report,
}: {
  locale: string;
  labels: AgentReportLabels;
  report: AgentReport;
}) {
  const sortedSources = [...report.leadsBySource].sort((a, b) => b.leads - a.leads);
  const maxSource = Math.max(1, ...sortedSources.map((s) => s.leads));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Stat
          featured
          title={labels.conversionTitle}
          value={report.leadToViewingPct === null ? labels.noData : `${report.leadToViewingPct}%`}
          hint={`${fmtInt(report.leadsWithViewing, locale)} / ${fmtInt(report.leadsTotal, locale)}`}
        />
        <Stat
          title={labels.responseTitle}
          value={
            report.firstResponse.aiMedianSeconds === null
              ? labels.noData
              : fmtDuration(report.firstResponse.aiMedianSeconds, labels, locale)
          }
          hint={
            report.firstResponse.humanMedianSeconds === null
              ? labels.responseAi
              : `${labels.responseHuman}: ${fmtDuration(report.firstResponse.humanMedianSeconds, labels, locale)}`
          }
        />
        <Stat
          title={labels.noShowTitle}
          value={report.noShowRatePct === null ? labels.noData : `${report.noShowRatePct}%`}
          hint={labels.noShowSample.replace(
            '{count}',
            fmtInt(report.viewingsWithOutcome, locale),
          )}
        />
      </div>

      <section className={APP_CARD}>
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-white/[0.06] pb-4">
          <h2 className="font-display text-base font-semibold tracking-tight text-neutral-50">
            {labels.leadsTitle}
          </h2>
          <span className={`${APP_BADGE} tabular-nums text-neutral-300`}>
            <span className="text-neutral-400">{labels.leadsTotal}:</span>
            <span className="font-mono text-neutral-100">
              {fmtInt(report.leadsTotal, locale)}
            </span>
          </span>
        </div>
        {sortedSources.length === 0 ? (
          <p className="mt-4 text-sm text-neutral-400">{labels.noData}</p>
        ) : (
          <div className="relative mt-4">
            {/* Subtle vertical quarter-grid lines behind the bar tracks */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-32 right-14 hidden grid-cols-4 sm:grid"
            >
              <span className="border-l border-white/[0.04]" />
              <span className="border-l border-white/[0.04]" />
              <span className="border-l border-white/[0.04]" />
              <span className="border-l border-r border-white/[0.04]" />
            </div>
            <ul className="relative space-y-3">
              {sortedSources.map((s, idx) => {
                const widthPct = Math.max(4, Math.round((s.leads / maxSource) * 100));
                return (
                  <li key={s.source} className="flex items-center gap-3">
                    <span className="w-28 shrink-0 truncate text-sm text-neutral-200 sm:w-32">
                      {sourceLabel(s.source, labels)}
                    </span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface-elevated">
                      <div
                        className={
                          'h-full rounded-full ' +
                          (idx === 0 ? 'bg-sand-300' : 'bg-sand-200/50')
                        }
                        style={{ width: `${widthPct}%` }}
                        aria-hidden="true"
                      />
                    </div>
                    <span className="w-11 shrink-0 text-right font-mono text-sm font-medium tabular-nums text-neutral-100">
                      {fmtInt(s.leads, locale)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
