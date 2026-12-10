import Link from 'next/link';
import { queryCommandCenterMetrics } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';
import { APP_EYEBROW, APP_PANEL } from '@/components/app-chrome';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params: _params,
}: {
  params: Promise<{ locale: string }>;
}) {
  await requireAdmin();
  return { title: 'Overview · Admin', robots: { index: false, follow: false } };
}

type Window = '7' | '30' | 'all';
const WINDOWS: { key: Window; label: string }[] = [
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: 'all', label: 'All time' },
];
function sinceFor(w: Window): Date | undefined {
  if (w === 'all') return undefined;
  return new Date(Date.now() - (w === '7' ? 7 : 30) * 86_400_000);
}

function Kpi({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className={APP_PANEL}>
      <div className={`${APP_EYEBROW} text-neutral-400`}>
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-neutral-50">
        {value}
      </div>
      {sub && <div className="mt-0.5 text-xs tabular-nums text-neutral-500">{sub}</div>}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-8">
      <h2 className={`mb-3 ${APP_EYEBROW} text-neutral-400`}>
        {title}
      </h2>
      {children}
    </section>
  );
}

const compact = (n: number) => n.toLocaleString('en-US');

export default async function AdminOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ window?: string }>;
}) {
  await requireAdmin();
  const { locale } = await params;
  const sp = await searchParams;
  const win: Window =
    sp.window === '7' || sp.window === 'all' ? sp.window : '30';
  const since = sinceFor(win);
  const cc = await queryCommandCenterMetrics({ since });
  const videoBacklog = cc.videos.queued + cc.videos.processing;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
          Command center
        </h1>
        <div className="flex gap-1 rounded-lg border border-white/[0.08] bg-surface p-0.5">
          {WINDOWS.map((w) => (
            <Link
              key={w.key}
              href={`/${locale}/app/admin?window=${w.key}`}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${
                win === w.key
                  ? 'bg-sand-200 text-neutral-950'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              {w.label}
            </Link>
          ))}
        </div>
      </div>

      <Section title="Product surface">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi
            label="Users"
            value={compact(cc.users.total)}
            sub={`+${compact(cc.users.newInWindow)} in window · ${compact(cc.users.demo)} demo`}
          />
          <Kpi
            label="Listings"
            value={compact(cc.listings.total)}
            sub={`${compact(cc.listings.active)} active · ${compact(cc.listings.published)} published`}
          />
          <Kpi
            label="Buyer conversations"
            value={compact(cc.conversations.total)}
            sub={`${compact(cc.conversations.awaitingOperator)} need operator · ${compact(cc.conversations.pendingContact)} pending contact`}
          />
          <Kpi
            label="Leads"
            value={compact(cc.leads.total)}
            sub={`${compact(cc.leads.qualified)} qualified · +${compact(cc.leads.newInWindow)} in window`}
          />
        </div>
      </Section>

      <Section title="Operations">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi
            label="Video queue"
            value={compact(videoBacklog)}
            sub={`${compact(cc.videos.stuck)} stuck · ${compact(cc.videos.failed)} failed`}
          />
          <Kpi
            label="WhatsApp"
            value={`${compact(cc.whatsapp.connected)}/${compact(cc.whatsapp.paired)}`}
            sub={`${compact(cc.whatsapp.disconnected)} disconnected · ${compact(cc.whatsapp.neverConnected)} never connected`}
          />
          <Kpi
            label="Marketing"
            value={compact(cc.marketing.total)}
            sub={`${compact(cc.marketing.scheduled)} scheduled · ${compact(cc.marketing.published)} published`}
          />
          <Kpi
            label="Viewings"
            value={compact(cc.viewings.total)}
            sub={`${compact(cc.viewings.pending)} pending · ${compact(cc.viewings.upcomingConfirmed)} upcoming confirmed`}
          />
        </div>
      </Section>

      <Section title="Message flow">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi
            label="Messages"
            value={compact(cc.messages.inWindow)}
            sub={`${compact(cc.messages.inboundInWindow)} inbound · ${compact(cc.messages.outboundInWindow)} outbound`}
          />
          <Kpi
            label="Conversation mix"
            value={`${compact(cc.conversations.whatsapp)} / ${compact(cc.conversations.web)}`}
            sub="WhatsApp / web chat"
          />
          <Kpi
            label="Videos made"
            value={compact(cc.videos.ready)}
            sub={`+${compact(cc.videos.newInWindow)} in window`}
          />
          <Kpi
            label="Failed videos"
            value={compact(cc.videos.failedInWindow)}
            sub="failed in selected window"
          />
        </div>
      </Section>
    </div>
  );
}
