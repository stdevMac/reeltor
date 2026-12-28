import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getAdminOrganizationDetail } from '@reeltor/db';
import { isUuid } from '@/lib/uuid';
import { requireAdmin } from '@/lib/admin';
import { APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params: _params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  await requireAdmin();
  return { title: 'Organization · Admin', robots: { index: false, follow: false } };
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
  <div className="flex justify-between gap-3 py-1 text-sm">
    <span className="text-neutral-500">{k}</span>
    <span className="text-right tabular-nums text-neutral-200">{v}</span>
  </div>
);

const fmt = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '—');

export default async function AdminOrganizationDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  await requireAdmin();
  const { locale, id } = await params;
  if (!isUuid(id)) notFound();
  const d = await getAdminOrganizationDetail(id);
  if (!d) notFound();

  return (
    <div>
      <h1 className="mb-1 font-display text-xl font-semibold tracking-tight text-neutral-50">{d.name}</h1>
      <p className="mb-6 text-xs tabular-nums text-neutral-400">
        /{d.slug} · created {fmt(d.createdAt)} · <span className="font-mono">{d.id}</span>
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Owner & membership">
          <div className="mb-2 flex justify-between gap-3 py-1 text-sm">
            <span className="text-neutral-500">Owner</span>
            <Link
              href={`/${locale}/app/admin/users/${d.owner.userId}`}
              className="text-right text-neutral-100 hover:underline"
            >
              {d.owner.email}
            </Link>
          </div>
          <Row k="Active members" v={String(d.activeMemberCount)} />
          <Row k="Brand name" v={d.brandName ?? '—'} />
        </Panel>

        <Panel title="Team activity">
          <Row k="Listings" v={String(d.activity.listings)} />
          <Row k="Videos" v={String(d.activity.videos)} />
          <Row k="Failed videos" v={String(d.activity.failedVideos)} />
          <Row k="Conversations" v={String(d.activity.conversations)} />
          <Row k="Leads" v={String(d.activity.leads)} />
          <Row k="Qualified leads" v={String(d.activity.qualifiedLeads)} />
          <Row k="Marketing posts" v={String(d.activity.marketingPosts)} />
          <Row k="Viewings" v={String(d.activity.viewings)} />
          <Row k="Pending viewings" v={String(d.activity.pendingViewings)} />
        </Panel>

        <Panel title="Members">
          <div className="space-y-2">
            {d.members.map((m) => (
              <div
                key={m.userId}
                className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-surface-elevated px-3 py-2 text-xs"
              >
                <div>
                  <Link
                    href={`/${locale}/app/admin/users/${m.userId}`}
                    className="text-neutral-100 hover:underline"
                  >
                    {m.email}
                  </Link>
                  <div className="mt-0.5 text-neutral-500">
                    {m.role}
                    {m.isOwner ? ' · owner' : ''}
                    {m.status !== 'active' ? ` · ${m.status}` : ''}
                  </div>
                </div>
                <span className="tabular-nums text-neutral-500">{fmt(m.joinedAt)}</span>
              </div>
            ))}
            {d.members.length === 0 && (
              <p className="text-sm text-neutral-400">No members.</p>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
