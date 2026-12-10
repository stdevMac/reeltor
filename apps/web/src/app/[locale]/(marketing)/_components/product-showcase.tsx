import {
  CalendarCheck,
  ChatsCircle,
  Fire,
  Lightning,
  Translate,
  UserFocus,
} from '@phosphor-icons/react/dist/ssr';

export interface ProductShowcaseLabels {
  inboxTitle: string;
  filterAll: string;
  filterNeedsYou: string;
  conversations: {
    name: string;
    listing: string;
    preview: string;
    status: string;
    time: string;
    tone: 'attention' | 'success' | 'neutral';
  }[];
  leadTitle: string;
  leadTemp: string;
  leadRows: { label: string; value: string }[];
  leadExtracted: string;
  agendaTitle: string;
  agendaItem: string;
  captions: [string, string, string];
}

/**
 * Illustrative, RSC-only dashboard mockup for the landing page. Built from
 * markup rather than a screenshot so it localizes, stays crisp on every
 * viewport, and never goes stale when the real UI changes.
 */
export function ProductShowcase({ labels }: { labels: ProductShowcaseLabels }) {
  return (
    <div className="relative">
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
        {/* Window chrome */}
        <div className="flex items-center gap-2 border-b border-white/[0.08] bg-surface-elevated px-4 py-3">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-white/[0.12]" />
          <span className="ml-3 rounded-md bg-canvas px-2.5 py-1 font-mono text-xs text-neutral-400">
            your-agency.example/app/inbox
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[1.5fr_1fr]">
          {/* Inbox */}
          <div className="border-b border-white/[0.08] p-4 md:border-b-0 md:border-r md:p-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ChatsCircle size={16} weight="bold" className="text-sand-200" aria-hidden="true" />
                <span className="font-display text-base font-semibold text-neutral-50">
                  {labels.inboxTitle}
                </span>
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-surface-elevated p-0.5 text-xs">
                <span className="rounded-md px-2.5 py-1 text-neutral-400">
                  {labels.filterAll}
                </span>
                <span className="rounded-md bg-sand-200 px-2.5 py-1 font-medium text-neutral-950">
                  {labels.filterNeedsYou}
                </span>
              </div>
            </div>

            <ul className="mt-4 divide-y divide-white/[0.06]">
              {labels.conversations.map((c) => (
                <li key={c.name} className="flex items-start gap-3 py-3">
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-elevated text-xs font-semibold text-neutral-200"
                  >
                    {c.name.slice(0, 1)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium text-neutral-50">
                        {c.name}
                        <span className="ml-1.5 text-xs font-normal text-neutral-400">
                          {c.listing}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-neutral-400">
                        {c.time}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-neutral-300">
                      {c.preview}
                    </p>
                    <StatusPill tone={c.tone}>{c.status}</StatusPill>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {/* Lead profile + agenda */}
          <div className="flex flex-col gap-4 p-4 md:p-6">
            <div className="rounded-xl border border-white/[0.08] bg-surface-elevated p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UserFocus size={16} weight="bold" className="text-sand-200" aria-hidden="true" />
                  <span className="text-sm font-semibold text-neutral-50">
                    {labels.leadTitle}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 rounded-md border border-sand-300/35 bg-sand-300/[0.10] px-2 py-0.5 text-xs font-medium text-sand-100">
                  <Fire size={11} weight="fill" aria-hidden="true" />
                  {labels.leadTemp}
                </span>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                {labels.leadRows.map((r) => (
                  <div key={r.label} className="min-w-0">
                    <dt className="text-xs font-medium text-neutral-400">
                      {r.label}
                    </dt>
                    <dd className="mt-0.5 truncate text-xs font-medium text-neutral-100">
                      {r.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 border-t border-white/[0.06] pt-2.5 text-xs text-neutral-400">
                {labels.leadExtracted}
              </p>
            </div>

            <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-4">
              <div className="flex items-center gap-2">
                <CalendarCheck size={16} weight="bold" className="text-emerald-200" aria-hidden="true" />
                <span className="text-sm font-semibold text-neutral-50">
                  {labels.agendaTitle}
                </span>
              </div>
              <p className="mt-2 text-xs text-emerald-100">{labels.agendaItem}</p>
            </div>
          </div>
        </div>
      </div>

      <ul className="mt-8 grid gap-4 sm:grid-cols-3">
        {[
          { icon: Translate, text: labels.captions[0] },
          { icon: CalendarCheck, text: labels.captions[1] },
          { icon: Lightning, text: labels.captions[2] },
        ].map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sand-300/[0.10] text-sand-200">
              <Icon size={14} weight="bold" aria-hidden="true" />
            </span>
            <span className="text-sm leading-snug text-neutral-300">{text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusPill({
  tone,
  children,
}: {
  tone: 'attention' | 'success' | 'neutral';
  children: string;
}) {
  const cls =
    tone === 'attention'
      ? 'border-sand-300/35 bg-sand-300/[0.10] text-sand-100'
      : tone === 'success'
        ? 'border-emerald-400/30 bg-emerald-400/[0.08] text-emerald-100'
        : 'border-white/[0.08] bg-surface-elevated text-neutral-400';
  return (
    <span
      className={`mt-1.5 inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${cls}`}
    >
      {children}
    </span>
  );
}
