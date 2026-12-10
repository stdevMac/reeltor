import { durationUnit, type AgentReport } from '@reeltor/db';
import { APP_EYEBROW } from '@/components/app-chrome';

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
}: {
  title: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-[20px] border border-white/[0.06] bg-white/[0.015] p-5">
      <div className={`${APP_EYEBROW} text-sand-200`}>
        {title}
      </div>
      <div className="mt-2 font-display text-[28px] font-semibold tracking-tighter text-sand-100">
        {value}
      </div>
      {hint ? <p className="mt-1 text-[12.5px] text-neutral-400">{hint}</p> : null}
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
  const maxSource = Math.max(1, ...report.leadsBySource.map((s) => s.leads));
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Stat
          title={labels.conversionTitle}
          value={report.leadToViewingPct === null ? labels.noData : `${report.leadToViewingPct}%`}
          hint={`${fmtInt(report.viewingsBooked, locale)} / ${fmtInt(report.leadsTotal, locale)}`}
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

      <section className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-display text-[16px] font-semibold tracking-tight text-neutral-50">
            {labels.leadsTitle}
          </h2>
          <span className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-500">
            {labels.leadsTotal}: {fmtInt(report.leadsTotal, locale)}
          </span>
        </div>
        {report.leadsBySource.length === 0 ? (
          <p className="mt-4 text-[13.5px] text-neutral-400">{labels.noData}</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {report.leadsBySource.map((s) => (
              <li key={s.source} className="flex items-center gap-3">
                <span className="w-32 shrink-0 truncate text-[13px] text-neutral-300">
                  {sourceLabel(s.source, labels)}
                </span>
                <span
                  className="h-2 rounded-full bg-sand-200/70"
                  style={{ width: `${Math.round((s.leads / maxSource) * 100)}%` }}
                  aria-hidden="true"
                />
                <span className="ml-auto font-display text-[15px] text-neutral-100">
                  {fmtInt(s.leads, locale)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
