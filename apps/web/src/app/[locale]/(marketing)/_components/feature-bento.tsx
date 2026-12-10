import Image from 'next/image';
import {
  ArrowRight,
  CheckCircle,
  FilmSlate,
  Globe,
  MagnifyingGlass,
  Sparkle,
  UsersThree,
} from '@phosphor-icons/react/dist/ssr';

export interface FeatureBentoLabels {
  inbox: {
    name: string;
    body: string;
    mockAi: string;
    mockYou: string;
    mockQ1: string;
    mockA1: string;
    mockQ2: string;
  };
  leads: {
    name: string;
    body: string;
    mockQuery: string;
    mockResult: string;
    mockRows: [string, string, string];
  };
  listings: {
    name: string;
    body: string;
    mockTitle: string;
    mockPrice: string;
    mockStatus: string;
    imageAlt: string;
  };
  publicSite: { name: string; body: string; mockUrl: string; mockCta: string };
  aiTools: {
    name: string;
    body: string;
    mockPhoto: string;
    mockVideo: string;
    mockMatch: string;
    proTag: string;
  };
  team: {
    name: string;
    body: string;
    mockPool: string;
    mockInvite: string;
    mockCap: string;
    cta: string;
    href: string;
  };
}

/**
 * Bento grid of the five product surfaces, each with a small illustrative
 * mock so the visitor sees the product instead of reading about it. RSC only.
 */
export function FeatureBento({ labels }: { labels: FeatureBentoLabels }) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-6">
      {/* Inbox */}
      <Tile className="md:col-span-3">
        <MockFrame>
          <div className="space-y-2">
            <Bubble side="left">
              <span className="text-neutral-200">{labels.inbox.mockQ1}</span>
            </Bubble>
            <Bubble side="right" tone="ai">
              <span>{labels.inbox.mockA1}</span>
              <span className="mt-1 block text-[10px] text-sand-700/90">{labels.inbox.mockAi}</span>
            </Bubble>
            <Bubble side="left">
              <span className="text-neutral-200">{labels.inbox.mockQ2}</span>
            </Bubble>
            <div className="flex justify-end">
              <span className="inline-flex items-center gap-1 rounded-full border border-sand-300/40 bg-sand-300/[0.10] px-2 py-0.5 text-[10.5px] font-medium text-sand-100">
                {labels.inbox.mockYou}
              </span>
            </div>
          </div>
        </MockFrame>
        <TileText name={labels.inbox.name} body={labels.inbox.body} />
      </Tile>

      {/* Lead bank */}
      <Tile className="md:col-span-3">
        <MockFrame>
          <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[12px] text-neutral-200">
            <MagnifyingGlass size={13} aria-hidden="true" className="shrink-0 text-neutral-400" />
            <span className="truncate">{labels.leads.mockQuery}</span>
          </div>
          <div className="mt-3 flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-sand-200">{labels.leads.mockResult}</span>
            <UsersThree size={14} className="text-neutral-500" aria-hidden="true" />
          </div>
          <ul className="mt-2 space-y-1.5">
            {[
              ['Camila R.', labels.leads.mockRows[0]],
              ['Martín P.', labels.leads.mockRows[1]],
              ['Ana L.', labels.leads.mockRows[2]],
            ].map(([n, d]) => (
              <li
                key={n}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-1.5"
              >
                <span className="text-[12px] font-medium text-neutral-100">{n}</span>
                <span className="truncate text-[11px] text-neutral-400">{d}</span>
              </li>
            ))}
          </ul>
        </MockFrame>
        <TileText name={labels.leads.name} body={labels.leads.body} />
      </Tile>

      {/* Listings */}
      <Tile className="md:col-span-2">
        <MockFrame padded={false}>
          <div className="relative h-[120px] overflow-hidden">
            <Image
              src="/images/landing/palermo-loft.png"
              alt={labels.listings.imageAlt}
              fill
              sizes="(max-width: 768px) 100vw, 360px"
              className="object-cover"
            />
            <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#0c0c0c] via-transparent to-transparent" />
            <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-[#0c0c0c]/80 px-2 py-0.5 text-[10.5px] font-medium text-emerald-100">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              {labels.listings.mockStatus}
            </span>
          </div>
          <div className="px-3.5 pb-3.5 pt-2">
            <div className="text-[13px] font-medium text-neutral-50">{labels.listings.mockTitle}</div>
            <div className="mt-0.5 text-[12px] text-sand-200">{labels.listings.mockPrice}</div>
          </div>
        </MockFrame>
        <TileText name={labels.listings.name} body={labels.listings.body} />
      </Tile>

      {/* Public site */}
      <Tile className="md:col-span-2">
        <MockFrame>
          <div className="flex items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] text-neutral-300">
            <Globe size={12} aria-hidden="true" className="shrink-0 text-neutral-500" />
            <span className="truncate">{labels.publicSite.mockUrl}</span>
          </div>
          <div className="mt-3 flex items-center gap-3">
            <span aria-hidden="true" className="h-9 w-9 shrink-0 rounded-full bg-gradient-to-br from-sand-300/40 to-sand-600/40" />
            <div className="min-w-0">
              <div className="h-2 w-24 rounded bg-white/[0.14]" />
              <div className="mt-1.5 h-2 w-16 rounded bg-white/[0.07]" />
            </div>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            <span aria-hidden="true" className="h-9 rounded-md bg-white/[0.06]" />
            <span aria-hidden="true" className="h-9 rounded-md bg-white/[0.06]" />
            <span aria-hidden="true" className="h-9 rounded-md bg-white/[0.06]" />
          </div>
          <div className="mt-3 flex items-center justify-center gap-1.5 rounded-full bg-sand-200 py-1.5 text-[11.5px] font-medium text-neutral-950">
            {labels.publicSite.mockCta}
            <ArrowRight size={11} weight="bold" aria-hidden="true" />
          </div>
        </MockFrame>
        <TileText name={labels.publicSite.name} body={labels.publicSite.body} />
      </Tile>

      {/* Listing AI */}
      <Tile className="md:col-span-2">
        <MockFrame>
          <ul className="space-y-2">
            {[
              { icon: Sparkle, text: labels.aiTools.mockPhoto, pro: false },
              { icon: FilmSlate, text: labels.aiTools.mockVideo, pro: false },
              { icon: UsersThree, text: labels.aiTools.mockMatch, pro: true },
            ].map(({ icon: Icon, text, pro }) => (
              <li
                key={text}
                className="flex items-center gap-2.5 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-2"
              >
                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sand-300/[0.12] text-sand-200">
                  <Icon size={12} weight="bold" aria-hidden="true" />
                </span>
                <span className="flex-1 truncate text-[12px] text-neutral-100">{text}</span>
                {pro ? (
                  <span className="rounded-full border border-sand-300/40 px-1.5 py-px text-[9.5px] font-medium uppercase tracking-[0.08em] text-sand-200">
                    {labels.aiTools.proTag}
                  </span>
                ) : (
                  <CheckCircle size={14} weight="fill" className="text-emerald-300" aria-hidden="true" />
                )}
              </li>
            ))}
          </ul>
        </MockFrame>
        <TileText name={labels.aiTools.name} body={labels.aiTools.body} />
      </Tile>

      {/* Team / brokerage */}
      <Tile className="md:col-span-6">
        <div className="grid gap-5 md:grid-cols-[1.1fr_1fr] md:items-center">
          <MockFrame>
            <ul className="space-y-2">
              {[labels.team.mockPool, labels.team.mockInvite, labels.team.mockCap].map(
                (text) => (
                  <li
                    key={text}
                    className="flex items-center gap-2.5 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-2"
                  >
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sand-300/[0.12] text-sand-200">
                      <UsersThree size={12} weight="bold" aria-hidden="true" />
                    </span>
                    <span className="truncate text-[12px] text-neutral-100">{text}</span>
                  </li>
                ),
              )}
            </ul>
          </MockFrame>
          <div>
            <TileText name={labels.team.name} body={labels.team.body} />
            <a
              href={labels.team.href}
              className="mt-4 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-sand-200 underline-offset-4 hover:underline"
            >
              {labels.team.cta}
              <ArrowRight size={14} weight="bold" aria-hidden="true" />
            </a>
          </div>
        </div>
      </Tile>
    </div>
  );
}

function Tile({ className = '', children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={`group flex flex-col rounded-[24px] border border-white/[0.07] bg-white/[0.015] p-5 transition hover:border-sand-300/30 hover:bg-white/[0.025] ${className}`}
    >
      {children}
    </div>
  );
}

function MockFrame({ children, padded = true }: { children: React.ReactNode; padded?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={
        'overflow-hidden rounded-[16px] border border-white/[0.06] bg-[#0c0c0c] ' +
        (padded ? 'p-3.5' : '')
      }
    >
      {children}
    </div>
  );
}

function TileText({ name, body }: { name: string; body: string }) {
  return (
    <div className="mt-5">
      <h3 className="font-display text-[19px] font-medium tracking-tight text-neutral-50">{name}</h3>
      <p className="mt-2 text-[14px] leading-relaxed text-neutral-400">{body}</p>
    </div>
  );
}

function Bubble({
  side,
  tone = 'buyer',
  children,
}: {
  side: 'left' | 'right';
  tone?: 'buyer' | 'ai';
  children: React.ReactNode;
}) {
  return (
    <div className={side === 'right' ? 'flex justify-end' : 'flex'}>
      <div
        className={
          'max-w-[85%] rounded-[12px] px-2.5 py-1.5 text-[12px] leading-snug ' +
          (tone === 'ai'
            ? 'rounded-tr-[4px] bg-sand-100 text-neutral-950'
            : 'rounded-tl-[4px] border border-white/[0.06] bg-white/[0.04]')
        }
      >
        {children}
      </div>
    </div>
  );
}
