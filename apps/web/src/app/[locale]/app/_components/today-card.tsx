import Link from 'next/link';
import { CalendarBlank, ChatCircleText, UserPlus } from '@phosphor-icons/react/dist/ssr';
import { APP_CARD } from '@/components/app-chrome';
import type { DashboardToday, TodayViewing } from '@/lib/dashboard';

export interface TodayCardLabels {
  title: string;
  viewingsTitle: string;
  noViewings: string;
  overnightLeads: string;
  overnightMessages: string;
  since: string;
  unnamedBuyer: string;
}

export function todayViewingHref(locale: string, v: Pick<TodayViewing, 'conversationId'>): string {
  return v.conversationId
    ? `/${locale}/app/inbox/${v.conversationId}`
    : `/${locale}/app/agenda?mode=day`;
}

/** "Today" panel: overnight movement plus the viewing timeline for the day. */
export function TodayCard({
  locale,
  timezone,
  today,
  labels,
}: {
  locale: string;
  timezone: string | null;
  today: DashboardToday;
  labels: TodayCardLabels;
}) {
  const timeFmt = (() => {
    try {
      return new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        ...(timezone ? { timeZone: timezone } : {}),
      });
    } catch {
      return new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' });
    }
  })();
  const fmt = (n: number) => {
    try {
      return new Intl.NumberFormat(locale).format(n);
    } catch {
      return String(n);
    }
  };
  return (
    <section
      aria-label={labels.title}
      className={APP_CARD}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-lg font-semibold tracking-tight text-neutral-50">
          {labels.title}
        </h2>
        <span className="text-xs text-neutral-400">{labels.since}</span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Link
          href={`/${locale}/app/leads`}
          className="flex items-center gap-3 rounded-xl bg-surface-elevated px-3.5 py-3 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-neutral-300">
            <UserPlus size={15} weight="fill" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-2xl font-semibold leading-none tracking-tighter tabular-nums text-neutral-50">
              {fmt(today.overnightLeads)}
            </span>
            <span className="mt-1 block truncate text-xs text-neutral-400">
              {labels.overnightLeads}
            </span>
          </span>
        </Link>
        <Link
          href={`/${locale}/app/inbox`}
          className="flex items-center gap-3 rounded-xl bg-surface-elevated px-3.5 py-3 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
        >
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-neutral-300">
            <ChatCircleText size={15} weight="fill" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-2xl font-semibold leading-none tracking-tighter tabular-nums text-neutral-50">
              {fmt(today.overnightMessages)}
            </span>
            <span className="mt-1 block truncate text-xs text-neutral-400">
              {labels.overnightMessages}
            </span>
          </span>
        </Link>
      </div>
      <div className="mt-5 border-t border-white/[0.06] pt-5">
        <div className="flex items-center gap-2 text-xs font-medium text-neutral-300">
          <CalendarBlank size={14} weight="fill" aria-hidden="true" className="text-sand-200" />
          {labels.viewingsTitle}
        </div>
        {today.viewings.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-400">{labels.noViewings}</p>
        ) : (
          <ol className="mt-3 divide-y divide-white/[0.06]">
            {today.viewings.map((v) => (
              <li key={v.id}>
                <Link
                  href={todayViewingHref(locale, v)}
                  className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 outline-none transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  <span className="w-14 shrink-0 text-xs font-semibold tabular-nums text-sand-100">
                    {timeFmt.format(v.startAt)}
                  </span>
                  <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-neutral-100">
                      {v.buyerName ?? labels.unnamedBuyer}
                    </span>
                    {v.listingLabel && (
                      <span className="mt-0.5 block truncate text-xs text-neutral-400">
                        {v.listingLabel}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
