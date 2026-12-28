import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import {
  getSettings,
  isBackupScheduled,
  queryFailedVideos,
  queryStuckVideos,
  queryWhatsappHealth,
  readBackupHeartbeat,
} from '@reeltor/db';
import { resolveMessagingConfig } from '@reeltor/messaging';
import { requireAdmin } from '@/lib/admin';
import { summarizePlatformHealth, type PlatformHealthInput } from '@/lib/platform-health';
import { RetryButton } from './_components/retry-button';
import { APP_BADGE, APP_EYEBROW, APP_PANEL } from '@/components/app-chrome';

export const dynamic = 'force-dynamic';

/** Same rule as /api/ready: without a channel the runner never starts. */
async function isMessagingEnabled(): Promise<boolean> {
  try {
    const settings = await getSettings(['WA_TRANSPORT', 'TELEGRAM_BOT_TOKEN']);
    return resolveMessagingConfig({ ...process.env, ...settings })
      .externalMessagingEnabled;
  } catch {
    return resolveMessagingConfig().externalMessagingEnabled;
  }
}

function summarizeBackup(raw: string | null): PlatformHealthInput['backup'] {
  let backup;
  try {
    backup = raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
  if (typeof backup?.at !== 'string') return null;
  return {
    at: backup.at,
    offsite: backup.offsite === true,
    // Tri-state: null when the backup says nothing about Redis. Only an
    // explicit false should ever read as "not included".
    redisIncluded: typeof backup.redis_included === 'boolean' ? backup.redis_included : null,
    // `false` alone is not enough: status="absent" means there was no Redis
    // data to include, and summarize* keeps that row green.
    redisStatus: typeof backup.redis_status === 'string' ? backup.redis_status : null,
  };
}

async function loadPlatformHealth() {
  const [messagingEnabled, backupRaw] = await Promise.all([
    isMessagingEnabled(),
    readBackupHeartbeat().catch(() => null),
  ]);
  const release =
    process.env.RELEASE_SHA?.trim() || process.env.SENTRY_RELEASE?.trim() || null;
  const IORedis = (await import('ioredis')).default;
  const url = process.env.REDIS_URL;
  if (!url) {
    return summarizePlatformHealth({
      now: Date.now(),
      messagingEnabled,
      workerHeartbeatAt: null,
      waRunnerHeartbeatAt: null,
      backupScheduled: isBackupScheduled(),
      backup: summarizeBackup(backupRaw),
      queues: {},
      release,
    });
  }
  const client = new IORedis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    lazyConnect: true,
    enableOfflineQueue: false,
  });
  try {
    await client.connect();
    const [w, wa] = await Promise.all([
      client.get('reeltor:worker:heartbeat'),
      client.get('reeltor:wa-runner:heartbeat'),
    ]);
    const worker = w?.trim().startsWith('{') ? JSON.parse(w) : { at: w ?? null, queues: {} };
    return summarizePlatformHealth({
      now: Date.now(),
      messagingEnabled,
      workerHeartbeatAt: worker?.at ?? null,
      waRunnerHeartbeatAt: wa?.trim().startsWith('{') ? JSON.parse(wa).at : (wa ?? null),
      backupScheduled: isBackupScheduled(),
      backup: summarizeBackup(backupRaw),
      queues: worker?.queues ?? {},
      release,
    });
  } catch {
    return summarizePlatformHealth({
      now: Date.now(),
      messagingEnabled,
      workerHeartbeatAt: null,
      waRunnerHeartbeatAt: null,
      backupScheduled: isBackupScheduled(),
      backup: summarizeBackup(backupRaw),
      queues: {},
      release,
    });
  } finally {
    try {
      await client.quit();
    } catch {
      /* request is returning */
    }
  }
}

export async function generateMetadata({
  params: _params,
}: {
  params: Promise<{ locale: string }>;
}) {
  await requireAdmin();
  return { title: 'Ops · Admin', robots: { index: false, follow: false } };
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className={APP_PANEL}>
      <div className={`${APP_EYEBROW} text-neutral-400`}>{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-neutral-50">{value}</div>
      <div className="mt-0.5 text-xs text-neutral-500">{sub}</div>
    </div>
  );
}

function UserLink({
  locale,
  userId,
  email,
}: {
  locale: string;
  userId: string;
  email: string | null;
}) {
  return (
    <Link
      href={`/${locale}/app/admin/users/${userId}`}
      className="text-neutral-200 hover:underline"
    >
      {email ?? userId}
    </Link>
  );
}

export default async function AdminOpsPage(props?: {
  params: Promise<{ locale: string }>;
}) {
  await requireAdmin();
  const { locale } = props?.params ? await props.params : { locale: 'en' };
  const [failed, stuck, wa, health, t] = await Promise.all([
    queryFailedVideos(50),
    queryStuckVideos(15, 50),
    queryWhatsappHealth(100),
    loadPlatformHealth(),
    getTranslations({ locale, namespace: 'admin.ops' }),
  ]);

  return (
    <div>
      <h1 className="mb-6 font-display text-2xl font-semibold tracking-tight text-neutral-50">Ops queue</h1>

      <section className={`mb-8 ${APP_PANEL}`}>
        <div className="mb-3 flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              health.overall === 'ok'
                ? 'bg-emerald-400'
                : health.overall === 'warn'
                  ? 'bg-amber-400'
                  : 'bg-rose-400'
            }`}
          />
          <h2 className="text-sm font-medium text-neutral-200">Platform health</h2>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 md:grid-cols-5">
          {health.rows.map((r) => (
            <div key={r.key}>
              <dt className={`${APP_EYEBROW} text-neutral-400`}>{r.label}</dt>
              <dd
                className={`text-sm tabular-nums ${
                  r.state === 'ok'
                    ? 'text-neutral-300'
                    : r.state === 'warn'
                      ? 'text-amber-300'
                      : 'text-rose-300'
                }`}
              >
                {r.detail}
              </dd>
              {r.key === 'backup' && r.backupRedisIncluded != null && (
                <dd
                  className={`mt-0.5 text-xs ${
                    r.backupRedisIncluded ? 'text-neutral-500' : 'text-amber-300'
                  }`}
                >
                  {r.backupRedisIncluded ? t('backupRedisIncluded') : t('backupRedisNotIncluded')}
                </dd>
              )}
            </div>
          ))}
        </dl>
      </section>

      <div className="mb-8 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Kpi label="Failed videos" value={String(failed.length)} sub="ready for retry" />
        <Kpi label="Stuck videos" value={String(stuck.length)} sub="queued/processing older than 15 minutes" />
        <Kpi label="WhatsApp issues" value={String(wa.length)} sub="sessions with disconnect reasons" />
      </div>

      <section className="mb-10">
        <h2 className="mb-3 text-sm font-medium tabular-nums text-neutral-200">Failed videos ({failed.length})</h2>
        <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-surface">
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead className={`bg-surface-elevated ${APP_EYEBROW} text-neutral-400`}>
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Error</th>
                <th className="px-4 py-3 font-medium">Created</th>
                <th className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {failed.map((v) => (
                <tr key={v.id} className="text-neutral-300 hover:bg-surface-elevated">
                  <td className="px-4 py-3 text-neutral-400">
                    <UserLink locale={locale} userId={v.userId} email={v.email} />
                  </td>
                  <td className="px-4 py-3 text-neutral-500">{v.error ?? '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-500">{v.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                  <td className="px-4 py-3 text-right"><RetryButton videoId={v.id} /></td>
                </tr>
              ))}
              {failed.length === 0 && (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-neutral-400">No failed videos.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-sm font-medium tabular-nums text-neutral-200">Stuck videos ({stuck.length})</h2>
        <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-surface">
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead className={`bg-surface-elevated ${APP_EYEBROW} text-neutral-400`}>
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {stuck.map((v) => (
                <tr key={v.id} className="text-neutral-300 hover:bg-surface-elevated">
                  <td className="px-4 py-3 text-neutral-400">
                    <UserLink locale={locale} userId={v.userId} email={v.email} />
                  </td>
                  <td className="px-4 py-3"><span className={`${APP_BADGE} border-amber-400/25 bg-amber-500/10 text-amber-300`}>{v.status}</span></td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-500">{v.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {stuck.length === 0 && (
                <tr><td colSpan={3} className="px-4 py-8 text-center text-neutral-400">No stuck videos.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-medium tabular-nums text-neutral-200">WhatsApp health ({wa.length})</h2>
        <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-surface">
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead className={`bg-surface-elevated ${APP_EYEBROW} text-neutral-400`}>
              <tr>
                <th className="px-4 py-3 font-medium">User</th>
                <th className="px-4 py-3 font-medium">Reason</th>
                <th className="px-4 py-3 font-medium">Last connected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {wa.map((s) => (
                <tr key={s.userId} className="text-neutral-300 hover:bg-surface-elevated">
                  <td className="px-4 py-3 text-neutral-400">
                    <UserLink locale={locale} userId={s.userId} email={s.email} />
                  </td>
                  <td className="px-4 py-3">{s.lastDisconnectReason}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-neutral-500">
                    {s.lastConnectedAt ? s.lastConnectedAt.toISOString().slice(0, 16).replace('T', ' ') : '—'}
                  </td>
                </tr>
              ))}
              {wa.length === 0 && (
                <tr><td colSpan={3} className="px-4 py-8 text-center text-neutral-400">All WhatsApp sessions healthy.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
