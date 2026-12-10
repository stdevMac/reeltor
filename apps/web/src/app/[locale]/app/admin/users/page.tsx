import Link from 'next/link';
import { queryUserDirectory } from '@reeltor/db';
import { requireAdmin } from '@/lib/admin';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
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
  return { title: 'Users · Admin', robots: { index: false, follow: false } };
}

const PAGE_SIZE = 50;

function whatsappState(row: {
  whatsapp: {
    paired: boolean;
    connected: boolean;
    lastDisconnectReason: string | null;
  };
}): { label: string; detail: string } {
  if (!row.whatsapp.paired) return { label: 'Not paired', detail: 'no session' };
  if (row.whatsapp.connected) return { label: 'Connected', detail: 'healthy' };
  return {
    label: 'Disconnected',
    detail: row.whatsapp.lastDisconnectReason ?? 'unknown reason',
  };
}

export default async function AdminUsersPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  await requireAdmin();
  const { locale } = await params;
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? '1') || 1);
  const { rows, total } = await queryUserDirectory({
    search: sp.q?.trim() || undefined,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">Users</h1>
        <span className="text-xs tabular-nums text-neutral-400">{total} total</span>
      </div>

      <form className="mb-4 flex flex-wrap gap-2" action={`/${locale}/app/admin/users`}>
        <input
          name="q"
          defaultValue={sp.q ?? ''}
          placeholder="Search email or user id..."
          className={`${APP_INPUT} w-full sm:w-72`}
        />
        <button type="submit" className={APP_BTN_PRIMARY}>
          Search
        </button>
      </form>

      <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-surface">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className={`bg-surface-elevated ${APP_EYEBROW} text-neutral-400`}>
            <tr>
              <th className="px-4 py-3 font-medium">Email</th>
              <th className="px-4 py-3 font-medium">Role</th>
              <th className="px-4 py-3 font-medium">Activity</th>
              <th className="px-4 py-3 font-medium">WhatsApp</th>
              <th className="px-4 py-3 text-right font-medium">Joined</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {rows.map((r) => {
              const wa = whatsappState(r);
              return (
                <tr key={r.id} className="text-neutral-300 hover:bg-surface-elevated">
                  <td className="px-4 py-3">
                    <Link href={`/${locale}/app/admin/users/${r.id}`} className="text-neutral-100 hover:underline">
                      {r.email}
                    </Link>
                    <div className="mt-0.5 font-mono text-xs text-neutral-400">{r.id}</div>
                  </td>
                  <td className="px-4 py-3 text-neutral-400">
                    {r.role}
                  </td>
                  <td className="px-4 py-3 tabular-nums text-neutral-400">
                    <div>Listings {r.counts.listings} · Videos {r.counts.videos}</div>
                    <div className="text-xs text-neutral-400">
                      {r.counts.failedVideos} failed · Leads {r.counts.leads} · Threads {r.counts.conversations}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-neutral-400">
                    <span
                      className={
                        wa.label === 'Connected'
                          ? `${APP_BADGE} border-emerald-400/25 bg-emerald-500/10 text-emerald-300`
                          : wa.label === 'Disconnected'
                            ? `${APP_BADGE} border-amber-400/25 bg-amber-500/10 text-amber-300`
                            : `${APP_BADGE} text-neutral-400`
                      }
                    >
                      {wa.label}
                    </span>
                    <div className="mt-1 text-xs text-neutral-400">{wa.detail}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-neutral-500">
                    {r.createdAt.toISOString().slice(0, 10)}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-neutral-400">
                  No users match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-xs tabular-nums text-neutral-400">
          <span>Page {page} of {pages}</span>
          <div className="flex gap-2">
            {page > 1 && (
              <Link className={`${APP_BTN_SECONDARY} min-h-8 px-3 py-1 text-xs`} href={`/${locale}/app/admin/users?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), page: String(page - 1) })}`}>
                Prev
              </Link>
            )}
            {page < pages && (
              <Link className={`${APP_BTN_SECONDARY} min-h-8 px-3 py-1 text-xs`} href={`/${locale}/app/admin/users?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), page: String(page + 1) })}`}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
