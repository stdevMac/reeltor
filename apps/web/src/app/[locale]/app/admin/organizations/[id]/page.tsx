import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getAdminOrganizationDetail } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';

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
    <section className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-5">
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-neutral-400">{title}</h2>
      {children}
    </section>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3 py-1 text-[13px]">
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
  const d = await getAdminOrganizationDetail(id);
  if (!d) notFound();

  return (
    <div>
      <h1 className="mb-1 text-[20px] font-semibold text-neutral-50">{d.name}</h1>
      <p className="mb-6 text-[12px] text-neutral-500">
        /{d.slug} · created {fmt(d.createdAt)} · {d.id}
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Owner & membership">
          <div className="mb-2 flex justify-between gap-3 py-1 text-[13px]">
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
                className="flex items-center justify-between gap-3 rounded-md border border-white/[0.05] px-3 py-2 text-[12px]"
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
                <span className="text-neutral-500">{fmt(m.joinedAt)}</span>
              </div>
            ))}
            {d.members.length === 0 && (
              <p className="text-[13px] text-neutral-500">No members.</p>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
