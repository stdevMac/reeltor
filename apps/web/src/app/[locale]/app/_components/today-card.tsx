import Link from 'next/link';
import { CalendarBlank, ChatCircleText, UserPlus } from '@phosphor-icons/react/dist/ssr';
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
      className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-5 md:p-6"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-[18px] font-semibold tracking-tight text-neutral-50">
          {labels.title}
        </h2>
        <span className="text-[12px] text-neutral-500">{labels.since}</span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <Link
          href={`/${locale}/app/leads`}
          className="flex items-center gap-3 rounded-[16px] border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 transition hover:border-white/[0.14] hover:bg-white/[0.04]"
        >
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.05] text-neutral-300">
            <UserPlus size={15} weight="fill" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-[22px] font-semibold leading-none tracking-tighter tabular-nums text-neutral-50">
              {fmt(today.overnightLeads)}
            </span>
            <span className="mt-1 block truncate text-[11.5px] text-neutral-400">
              {labels.overnightLeads}
            </span>
          </span>
        </Link>
        <Link
          href={`/${locale}/app/inbox`}
          className="flex items-center gap-3 rounded-[16px] border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 transition hover:border-white/[0.14] hover:bg-white/[0.04]"
        >
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.05] text-neutral-300">
            <ChatCircleText size={15} weight="fill" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-[22px] font-semibold leading-none tracking-tighter tabular-nums text-neutral-50">
              {fmt(today.overnightMessages)}
            </span>
            <span className="mt-1 block truncate text-[11.5px] text-neutral-400">
              {labels.overnightMessages}
            </span>
          </span>
        </Link>
      </div>
      <div className="mt-5">
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-neutral-300">
          <CalendarBlank size={14} weight="fill" aria-hidden="true" className="text-sand-200" />
          {labels.viewingsTitle}
        </div>
        {today.viewings.length === 0 ? (
          <p className="mt-3 text-[13px] text-neutral-500">{labels.noViewings}</p>
        ) : (
          <ol className="mt-3 space-y-1.5">
            {today.viewings.map((v) => (
              <li key={v.id}>
                <Link
                  href={todayViewingHref(locale, v)}
                  className="flex items-center gap-3 rounded-xl bg-white/[0.02] px-3 py-2 outline-none transition hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                >
                  <span className="w-[52px] shrink-0 text-[12.5px] font-semibold tabular-nums text-sand-100">
                    {timeFmt.format(v.startAt)}
                  </span>
                  <span className="h-4 w-px bg-white/[0.08]" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] text-neutral-100">
                      {v.buyerName ?? labels.unnamedBuyer}
                    </span>
                    {v.listingLabel && (
                      <span className="mt-0.5 block truncate text-[12px] text-neutral-400">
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
