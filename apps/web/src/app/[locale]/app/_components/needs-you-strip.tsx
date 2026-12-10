import Link from 'next/link';
import {
  ArrowUpRight,
  CalendarCheck,
  ChatCircleDots,
  Fire,
} from '@phosphor-icons/react/dist/ssr';
import type { Icon } from '@phosphor-icons/react';

export interface NeedsYouLabels {
  title: string;
  allClear: string;
  hotLeads: string;
  hotLeadsHint: string;
  awaitingReply: string;
  awaitingReplyHint: string;
  viewingsToday: string;
  viewingsTodayHint: string;
}

type Tone = 'attention' | 'success' | 'warn' | 'danger' | 'neutral';

export function NeedsYouStrip({
  locale,
  hotLeads,
  awaitingReply,
  viewingsToday,
  labels,
}: {
  locale: string;
  hotLeads: number;
  awaitingReply: number;
  viewingsToday: number;
  labels: NeedsYouLabels;
}) {
  const app = `/${locale}/app`;
  const allClear = hotLeads === 0 && awaitingReply === 0 && viewingsToday === 0;

  return (
    <section aria-label={labels.title}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.08em] text-neutral-400">
          {labels.title}
        </h2>
        {allClear && (
          <p
            className="text-[12.5px] text-neutral-500"
            data-testid="needs-you-all-clear"
          >
            {labels.allClear}
          </p>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card
          icon={Fire}
          value={hotLeads}
          locale={locale}
          label={labels.hotLeads}
          hint={labels.hotLeadsHint}
          href={`${app}/leads?temp=hot`}
          tone={hotLeads > 0 ? 'attention' : 'neutral'}
        />
        <Card
          icon={ChatCircleDots}
          value={awaitingReply}
          locale={locale}
          label={labels.awaitingReply}
          hint={labels.awaitingReplyHint}
          href={`${app}/inbox?mode=needs_agent`}
          tone={awaitingReply > 0 ? 'attention' : 'neutral'}
        />
        <Card
          icon={CalendarCheck}
          value={viewingsToday}
          locale={locale}
          label={labels.viewingsToday}
          hint={labels.viewingsTodayHint}
          href={`${app}/agenda?mode=day`}
          tone={viewingsToday > 0 ? 'success' : 'neutral'}
        />
      </div>
    </section>
  );
}

const TONE: Record<Tone, { shell: string; icon: string; value: string }> = {
  attention: {
    shell:
      'border-sand-300/40 bg-sand-300/[0.07] hover:border-sand-300/60 hover:bg-sand-300/[0.11]',
    icon: 'bg-sand-300/15 text-sand-100',
    value: 'text-sand-50',
  },
  success: {
    shell:
      'border-emerald-400/30 bg-emerald-400/[0.05] hover:border-emerald-400/45 hover:bg-emerald-400/[0.08]',
    icon: 'bg-emerald-400/15 text-emerald-100',
    value: 'text-emerald-50',
  },
  warn: {
    shell:
      'border-amber-400/30 bg-amber-500/[0.05] hover:border-amber-400/45 hover:bg-amber-500/[0.08]',
    icon: 'bg-amber-400/15 text-amber-100',
    value: 'text-amber-50',
  },
  danger: {
    shell:
      'border-rose-400/35 bg-rose-500/[0.06] hover:border-rose-400/50 hover:bg-rose-500/[0.10]',
    icon: 'bg-rose-400/15 text-rose-100',
    value: 'text-rose-50',
  },
  neutral: {
    shell:
      'border-white/[0.06] bg-white/[0.015] hover:border-white/[0.14] hover:bg-white/[0.03]',
    icon: 'bg-white/[0.05] text-neutral-300',
    value: 'text-neutral-50',
  },
};

function Card({
  icon: IconCmp,
  value,
  locale,
  label,
  hint,
  href,
  tone,
}: {
  icon: Icon;
  value: number;
  locale: string;
  label: string;
  hint: string;
  href: string;
  tone: Tone;
}) {
  const formatted = (() => {
    try {
      return new Intl.NumberFormat(locale).format(value);
    } catch {
      return String(value);
    }
  })();
  const t = TONE[tone];
  return (
    <Link
      href={href}
      data-tone={tone}
      className={`group relative flex flex-col rounded-[20px] border px-4 py-4 outline-none transition focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas md:px-5 md:py-5 ${t.shell}`}
    >
      <div className="flex items-center justify-between">
        <span
          className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${t.icon}`}
        >
          <IconCmp size={16} weight="fill" aria-hidden="true" />
        </span>
        <ArrowUpRight
          size={14}
          weight="bold"
          aria-hidden="true"
          className="text-neutral-500 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-neutral-200"
        />
      </div>
      <div
        className={`mt-4 font-display text-[30px] font-semibold leading-none tracking-tighter tabular-nums md:text-[36px] ${t.value}`}
      >
        {formatted}
      </div>
      <div className="mt-2 text-[13px] font-medium leading-snug text-neutral-200">
        {label}
      </div>
      <div className="mt-0.5 text-[11.5px] text-neutral-500">{hint}</div>
    </Link>
  );
}
