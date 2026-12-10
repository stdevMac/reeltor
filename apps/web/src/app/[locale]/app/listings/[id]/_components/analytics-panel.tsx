/**
 * Track 11: per-listing analytics panel.
 *
 * Server component. Reads aggregates via `getListingAnalytics(listingId)`
 * (daily buckets in the agent's IANA timezone) and renders 3 KPI tiles +
 * a CSS-only daily-views sparkline.
 *
 * Why server, why no client interactivity:
 *   - The data only changes when the public surface fires beacons, which
 *     happens on a different page. The page already re-fetches on
 *     navigation back to /app/listings/<id>, so we don't need realtime.
 *   - CSS-only bars (height = ratio of max) keep this dependency-free
 *     and zero-JS. The 30-bar sparkline gives an instant "is this
 *     listing alive or dead?" read without dragging in a chart lib.
 *
 * Labels are passed in as plain strings so the parent server component
 * stays the only place that touches `next-intl`. This mirrors the
 * MatchingPanel / PhotoManager pattern in this same directory.
 */
import { getListingAnalytics } from '@/lib/listing-events';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface AnalyticsPanelLabels {
  title: string;
  subtitle: string;
  views: string;
  waClicks: string;
  contactOpens: string;
  sparkTitle: string;
  empty: string;
}

export async function AnalyticsPanel({
  listingId,
  labels,
  embedded,
  locale,
  timeZone,
}: {
  listingId: string;
  labels: AnalyticsPanelLabels;
  embedded?: boolean;
  locale?: string;
  timeZone?: string | null;
}) {
  const data = await getListingAnalytics(listingId, {
    sinceDays: 30,
    timeZone,
  });
  const totalViews = data.counts.view;
  const totalWa = data.counts.wa_click;
  const totalContact = data.counts.contact_open;
  const maxDaily = Math.max(1, ...data.daily.map((d) => d.views));
  const hasAny = totalViews + totalWa + totalContact > 0;

  return (
    <section
      aria-label={labels.title}
      className={
        embedded
          ? ''
          : 'mt-12 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-6 md:p-7'
      }
    >
      {!embedded && (
        <header className="flex items-baseline justify-between gap-3">
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {labels.title}
          </h2>
          <p className={`${APP_EYEBROW} text-neutral-500`}>
            {labels.subtitle}
          </p>
        </header>
      )}
      {embedded && (
        <p className={`mb-4 ${APP_EYEBROW} text-neutral-500`}>
          {labels.subtitle}
        </p>
      )}
      <div className="grid grid-cols-3 gap-3">
        <KpiTile label={labels.views} value={totalViews} locale={locale} />
        <KpiTile label={labels.waClicks} value={totalWa} locale={locale} />
        <KpiTile label={labels.contactOpens} value={totalContact} locale={locale} />
      </div>
      <div className="mt-6">
        <div className={`${APP_EYEBROW} text-neutral-500`}>
          {labels.sparkTitle}
        </div>
        {hasAny ? (
          <div
            className="mt-2 flex h-[44px] items-end gap-[2px]"
            role="img"
            aria-label={labels.sparkTitle}
          >
            {data.daily.map((d) => {
              // Height is a percentage of the max-daily value so a single
              // dramatic spike doesn't flatten the rest. Floor at 4% so a
              // zero-bar still draws a faint line — the sparkline is
              // meant to communicate continuity, not just peaks.
              const pct =
                d.views > 0 ? Math.max(8, (d.views / maxDaily) * 100) : 4;
              return (
                <div
                  key={d.date}
                  className={
                    d.views > 0
                      ? 'flex-1 rounded-sm bg-sand-200/80'
                      : 'flex-1 rounded-sm bg-white/[0.04]'
                  }
                  style={{ height: `${pct}%` }}
                  title={`${d.date}: ${d.views}`}
                />
              );
            })}
          </div>
        ) : (
          <p className="mt-2 text-[12.5px] leading-relaxed text-neutral-500">
            {labels.empty}
          </p>
        )}
      </div>
    </section>
  );
}

function KpiTile({ label, value, locale }: { label: string; value: number; locale?: string }) {
  return (
    <div className="rounded-[16px] border border-white/[0.06] bg-white/[0.02] px-4 py-3">
      <div className={`${APP_EYEBROW} text-neutral-400`}>
        {label}
      </div>
      <div className="mt-1 font-display text-[24px] font-semibold leading-none tracking-tight text-neutral-50">
        {value.toLocaleString(locale)}
      </div>
    </div>
  );
}
