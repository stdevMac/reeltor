import { isUuid } from '@/lib/uuid';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { queryUserDetail } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';
import { UserActions } from './_components/user-actions';
import { APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params: _params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  await requireAdmin();
  return { title: 'User · Admin', robots: { index: false, follow: false } };
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={APP_CARD + ' p-5'}>
      <h2 className={`mb-3 ${APP_EYEBROW} text-neutral-400`}>{title}</h2>
      {children}
    </section>
  );
}
const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between py-1 text-sm">
    <span className="text-neutral-500">{k}</span>
    <span className="tabular-nums text-neutral-200">{v}</span>
  </div>
);
const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '—');

export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  await requireAdmin();
  const { locale, id } = await params;
  if (!isUuid(id)) notFound();
  const d = await queryUserDetail(id);
  if (!d) notFound();

  return (
    <div>
      <h1 className="mb-1 font-display text-xl font-semibold tracking-tight text-neutral-50">{d.email}</h1>
      <p className="mb-6 text-xs tabular-nums text-neutral-400">
        Role: {d.role} · Joined {fmt(d.createdAt)} · <span className="font-mono">{d.id}</span>
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Organization">
          {d.organization ? (
            <>
              <div className="mb-2">
                <Link
                  href={`/${locale}/app/admin/organizations/${d.organization.id}`}
                  className="text-sm font-medium text-neutral-100 hover:underline"
                >
                  {d.organization.name}
                </Link>
                <p className="mt-0.5 text-xs text-neutral-500">/{d.organization.slug}</p>
              </div>
              <Row k="Role" v={d.organization.role} />
              <Row k="Membership" v={d.organization.membershipStatus} />
              <Row k="Owner" v={d.organization.isOwner ? 'yes' : 'no'} />
              <Row k="Active workspace" v={d.organization.isActiveOrg ? 'yes' : 'no'} />
              <Row k="Active members" v={String(d.organization.activeMemberCount)} />
            </>
          ) : (
            <p className="text-sm text-neutral-400">No active team membership.</p>
          )}
        </Panel>

        <Panel title="Activity">
          <div className={`mb-2 ${APP_EYEBROW} text-neutral-400`}>All scopes</div>
          <Row k="Listings" v={String(d.counts.listings)} />
          <Row k="Videos" v={String(d.counts.videos)} />
          <Row k="Failed videos" v={String(d.counts.failedVideos)} />
          <Row k="Conversations" v={String(d.counts.conversations)} />
          <Row k="Leads" v={String(d.counts.leads)} />
          <Row k="Qualified leads" v={String(d.counts.qualifiedLeads)} />
          <Row k="Marketing posts" v={String(d.counts.marketingPosts)} />
          <Row k="Viewings" v={String(d.counts.viewings)} />
          <Row k="Pending viewings" v={String(d.counts.pendingViewings)} />
          <Row k="WhatsApp" v={d.whatsapp ? (d.whatsapp.connected ? 'connected' : `disconnected (${d.whatsapp.lastDisconnectReason ?? 'unknown'})`) : 'not paired'} />
          <div className={`mt-3 border-t border-white/[0.06] pt-2 ${APP_EYEBROW} text-neutral-400`}>
            Personal scope
          </div>
          <Row k="Personal listings" v={String(d.personalActivity.listings)} />
          <Row k="Personal videos" v={String(d.personalActivity.videos)} />
          {d.organization && (
            <>
              <div className={`mt-3 border-t border-white/[0.06] pt-2 ${APP_EYEBROW} text-neutral-400`}>
                Team scope (this member)
              </div>
              <Row k="Team listings" v={String(d.organization.activity.listings)} />
              <Row k="Team videos" v={String(d.organization.activity.videos)} />
            </>
          )}
        </Panel>

        <Panel title="Recent videos">
          <div className="space-y-2">
            {d.recentVideos.map((v) => (
              <div key={v.id} className="rounded-lg border border-white/[0.06] bg-surface-elevated px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-neutral-400">{v.id.slice(0, 8)}</span>
                  <span className={v.status === 'failed' ? 'text-rose-300' : 'text-neutral-300'}>{v.status}</span>
                </div>
                <div className="mt-1 tabular-nums text-neutral-500">
                  {fmt(v.createdAt)}
                  {v.error ? ` · ${v.error}` : ''}
                </div>
              </div>
            ))}
            {d.recentVideos.length === 0 && (
              <p className="text-sm text-neutral-400">No videos yet.</p>
            )}
          </div>
        </Panel>

        <Panel title="Recent admin actions">
          <div className="space-y-2">
            {d.recentAudit.map((a, i) => (
              <div key={`${a.action}-${i}`} className="flex justify-between gap-3 py-1 text-xs">
                <span className="text-neutral-300">{a.action}</span>
                <span className="text-right tabular-nums text-neutral-500">{a.actorEmail} · {fmt(a.createdAt)}</span>
              </div>
            ))}
            {d.recentAudit.length === 0 && (
              <p className="text-sm text-neutral-400">No admin actions recorded.</p>
            )}
          </div>
        </Panel>

        <Panel title="Actions">
          <UserActions
            ownedTeam={d.organization?.isOwner ? { name: d.organization.name, members: d.organization.activeMemberCount } : null}
            userId={d.id}
            email={d.email}
            locale={locale}
          />
        </Panel>
      </div>
    </div>
  );
}
