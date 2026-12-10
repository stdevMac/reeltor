import { queryAuditLog } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_EYEBROW,
  APP_INPUT,
} from '@/components/app-chrome';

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
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">Audit log</h1>
        <span className="text-xs tabular-nums text-neutral-400">last {LIMIT}</span>
      </div>

      <form className="mb-4 flex flex-wrap gap-2" action={`/${locale}/app/admin/audit`}>
        <input
          name="action"
          defaultValue={action ?? ''}
          placeholder="Filter action"
          className={`${APP_INPUT} w-full sm:w-56`}
        />
        <input
          name="targetId"
          defaultValue={targetId ?? ''}
          placeholder="Filter target id"
          className={`${APP_INPUT} w-full font-mono placeholder:font-sans sm:w-72`}
        />
        <button type="submit" className={APP_BTN_PRIMARY}>
          Filter
        </button>
      </form>

      <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-surface">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className={`bg-surface-elevated ${APP_EYEBROW} text-neutral-400`}>
            <tr>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Target</th>
              <th className="px-4 py-3 font-medium">Metadata</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {rows.map((r) => {
              const meta = fmtMeta(r.metadata);
              return (
              <tr key={r.id} className="text-neutral-300 hover:bg-surface-elevated">
                <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-500">
                  {r.createdAt.toISOString().slice(0, 16).replace('T', ' ')}
                </td>
                <td className="px-4 py-3 text-neutral-400">{r.actorEmail}</td>
                <td className="px-4 py-3">
                  <span className={APP_BADGE}>
                    {r.action}
                  </span>
                </td>
                <td className="px-4 py-3 text-neutral-400">
                  {r.targetType}
                  {r.targetId ? ` · ${r.targetId}` : ''}
                </td>
                <td
                  className="max-w-[240px] truncate px-4 py-3 font-mono text-xs text-neutral-500"
                  title={meta || undefined}
                >
                  {meta}
                </td>
              </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-neutral-400">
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
