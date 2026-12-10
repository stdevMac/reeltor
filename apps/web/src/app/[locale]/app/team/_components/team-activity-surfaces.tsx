/**
 * RESP-01 activity surfaces shared by TeamPage and geometry tests.
 *
 * Cards below `sm`, table at `sm+`. Metrics stack as label/value rows (never a
 * 3-col uppercase tracking grid) so long es-AR/pt labels do not clip at
 * 320–390 CSS px.
 */

import { APP_EYEBROW } from '@/components/app-chrome';

export interface TeamActivityRow {
  userId: string;
  name: string;
  /** Former assignees from activityAssignees; omit/true for active members. */
  isActive?: boolean;
  activity: {
    activeListings: number;
    leads: number;
  };
  usage: {
    video: number;
  };
  caps: {
    video: number | null;
  };
}

export interface TeamActivityLabels {
  listings: string;
  leads: string;
  videos: string;
  agent: string;
  former: string;
}

function displayName(row: TeamActivityRow, former: string): string {
  const inactive = 'isActive' in row && row.isActive === false;
  return `${row.name}${inactive ? former : ''}`;
}

function videoCell(row: TeamActivityRow): string {
  return row.caps.video !== null
    ? `${row.usage.video} / ${row.caps.video}`
    : String(row.usage.video);
}

export function TeamActivitySurfaces({
  rows,
  labels,
}: {
  rows: TeamActivityRow[];
  labels: TeamActivityLabels;
}) {
  return (
    <>
      {/* RESP-01: stacked cards below sm; table only at sm+ (no min-w table
          that forces horizontal clipping on 320/375 phones). */}
      <ul data-testid="team-activity-cards" className="mt-4 space-y-3 sm:hidden">
        {rows.map((m) => (
          <li
            key={m.userId}
            className="rounded-[18px] border border-white/[0.06] bg-white/[0.015] p-4"
          >
            <p className="break-words text-[14px] font-medium text-neutral-100">
              {displayName(m, labels.former)}
            </p>
            {/* RESP-01: stacked metric rows — never force 3 equal columns with
                uppercase/wide tracking (es-AR "Propiedades" / long PT labels
                clip at 320–390). Keep dl/dt/dd semantics; desktop table
                remains the sm+ surface. */}
            <dl data-testid="team-activity-metrics" className="mt-3 space-y-2">
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <dt className="min-w-0 break-words text-[12px] leading-snug text-neutral-500">
                  {labels.listings}
                </dt>
                <dd className="shrink-0 font-mono text-[14px] tabular-nums text-neutral-200">
                  {m.activity.activeListings}
                </dd>
              </div>
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <dt className="min-w-0 break-words text-[12px] leading-snug text-neutral-500">
                  {labels.leads}
                </dt>
                <dd className="shrink-0 font-mono text-[14px] tabular-nums text-neutral-200">
                  {m.activity.leads}
                </dd>
              </div>
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <dt className="min-w-0 break-words text-[12px] leading-snug text-neutral-500">
                  {labels.videos}
                </dt>
                <dd className="shrink-0 font-mono text-[14px] tabular-nums text-neutral-200">
                  {videoCell(m)}
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <div
        data-testid="team-activity-table"
        className="mt-4 hidden overflow-x-auto rounded-[18px] border border-white/[0.06] sm:block"
      >
        <table className="w-full text-left">
          <thead>
            <tr className={`border-b border-white/[0.06] ${APP_EYEBROW} text-neutral-500`}>
              <th className="px-4 py-3 font-normal">{labels.agent}</th>
              <th className="px-4 py-3 text-right font-normal">{labels.listings}</th>
              <th className="px-4 py-3 text-right font-normal">{labels.leads}</th>
              <th className="px-4 py-3 text-right font-normal">{labels.videos}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr
                key={m.userId}
                className="border-b border-white/[0.04] last:border-0"
              >
                <td className="max-w-[14rem] break-words px-4 py-3 text-[14px] text-neutral-100">
                  {displayName(m, labels.former)}
                </td>
                <td className="px-4 py-3 text-right text-[14px] text-neutral-300">
                  {m.activity.activeListings}
                </td>
                <td className="px-4 py-3 text-right text-[14px] text-neutral-300">
                  {m.activity.leads}
                </td>
                <td className="px-4 py-3 text-right text-[14px] text-neutral-300">
                  {videoCell(m)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
