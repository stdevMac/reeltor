import { queryAuditLog } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params: _params,
}: {
  params: Promise<{ locale: string }>;
}) {
  await requireAdmin();
  return { title: 'Audit · Admin', robots: { index: false, follow: false } };
}

const LIMIT = 100;

function fmtMeta(m: unknown): string {
  if (m == null) return '';
  try {
    return JSON.stringify(m);
  } catch {
    return '';
  }
}

export default async function AdminAuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<{ action?: string; targetId?: string }>;
}) {
  await requireAdmin();
  const { locale } = await params;
  const sp = searchParams ? await searchParams : {};
  const action = sp.action?.trim() || undefined;
  const targetId = sp.targetId?.trim() || undefined;
  const rows = await queryAuditLog({ limit: LIMIT, action, targetId });

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-[22px] font-semibold text-neutral-50">Audit log</h1>
        <span className="text-[12px] text-neutral-500">last {LIMIT}</span>
      </div>

      <form className="mb-4 flex flex-wrap gap-2" action={`/${locale}/app/admin/audit`}>
        <input
          name="action"
          defaultValue={action ?? ''}
          placeholder="Filter action"
          className="w-56 rounded-md border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[13px] text-neutral-100 placeholder:text-neutral-600"
        />
        <input
          name="targetId"
          defaultValue={targetId ?? ''}
          placeholder="Filter target id"
          className="w-72 rounded-md border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 font-mono text-[13px] text-neutral-100 placeholder:font-sans placeholder:text-neutral-600"
        />
        <button className="rounded-md bg-sand-200 px-3 py-1.5 text-[13px] font-medium text-neutral-950">
          Filter
        </button>
      </form>

      <div className="overflow-x-auto rounded-xl border border-white/[0.06]">
        <table className="w-full min-w-[640px] text-left text-[13px]">
          <thead className="bg-white/[0.02] text-[11px] uppercase tracking-wide text-neutral-500">
            <tr>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Target</th>
              <th className="px-4 py-3 font-medium">Metadata</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {rows.map((r) => {
              const meta = fmtMeta(r.metadata);
              return (
              <tr key={r.id} className="text-neutral-300 hover:bg-white/[0.02]">
                <td className="px-4 py-3 tabular-nums text-neutral-500">
                  {r.createdAt.toISOString().slice(0, 16).replace('T', ' ')}
                </td>
                <td className="px-4 py-3 text-neutral-400">{r.actorEmail}</td>
                <td className="px-4 py-3">
                  <span className="rounded-sm bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-neutral-200">
                    {r.action}
                  </span>
                </td>
                <td className="px-4 py-3 text-neutral-400">
                  {r.targetType}
                  {r.targetId ? ` · ${r.targetId}` : ''}
                </td>
                <td
                  className="max-w-[240px] truncate px-4 py-3 font-mono text-[11px] text-neutral-500"
                  title={meta || undefined}
                >
                  {meta}
                </td>
              </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-neutral-600">
                  No admin actions recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
