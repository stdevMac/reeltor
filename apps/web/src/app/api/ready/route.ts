import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import IORedis from 'ioredis';
import { db, getSettings } from '@reeltor/db';
import {
  heartbeatKey,
  resolveMessagingConfig,
  WA_HEARTBEAT_MAX_AGE_MS,
} from '@reeltor/messaging';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WORKER_HEARTBEAT_KEY = 'reeltor:worker:heartbeat';
const HEARTBEAT_MAX_AGE_MS = WA_HEARTBEAT_MAX_AGE_MS;

type ServiceStatus = { alive: boolean; lastHeartbeat: string | null };

type ReadyBody = {
  ok: boolean;
  status: 'ready' | 'unready' | 'unknown';
  postgres: { ok: boolean };
  redis: { ok: boolean };
  worker: ServiceStatus;
  messaging: { enabled: boolean; alive: boolean; lastHeartbeat: string | null };
  /** Backward-compatible field for legacy monitoring probes. */
  waRunner: ServiceStatus;
};

function heartbeatAt(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { at?: unknown };
      return typeof parsed.at === 'string' ? parsed.at : null;
    } catch {
      return null;
    }
  }
  return raw;
}

function serviceStatus(raw: string | null): ServiceStatus {
  const at = heartbeatAt(raw);
  if (!at) return { alive: false, lastHeartbeat: null };
  const ageMs = Date.now() - Date.parse(at);
  if (!Number.isFinite(ageMs) || ageMs > HEARTBEAT_MAX_AGE_MS) {
    return { alive: false, lastHeartbeat: at };
  }
  return { alive: true, lastHeartbeat: at };
}

async function checkPostgresAndMessagingEnabled(): Promise<{
  pgOk: boolean;
  messagingEnabled: boolean;
}> {
  let messagingEnabled = resolveMessagingConfig().externalMessagingEnabled;
  try {
    await db.execute(sql`SELECT 1`);
    const settings = await getSettings(['WA_TRANSPORT', 'TELEGRAM_BOT_TOKEN']);
    messagingEnabled = resolveMessagingConfig({
      ...process.env,
      ...settings,
    }).externalMessagingEnabled;
    return { pgOk: true, messagingEnabled };
  } catch {
    return { pgOk: false, messagingEnabled };
  }
}

/**
 * GET /api/ready
 *
 * Background-service readiness:
 *   - Always verifies Postgres + Redis + `worker` heartbeat.
 *   - Checks the messaging module heartbeat ONLY when an external messaging
 *     channel (Telegram / Meta Cloud / Evolution) is enabled. When messaging
 *     is disabled (`WA_TRANSPORT=disabled` and no Telegram token), `/api/ready`
 *     returns `200 OK` as long as Postgres + Redis + worker are healthy.
 */
export async function GET() {
  const { pgOk, messagingEnabled } = await checkPostgresAndMessagingEnabled();

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    const body: ReadyBody = {
      ok: false,
      status: 'unknown',
      postgres: { ok: pgOk },
      redis: { ok: false },
      worker: { alive: false, lastHeartbeat: null },
      messaging: {
        enabled: messagingEnabled,
        alive: false,
        lastHeartbeat: null,
      },
      waRunner: { alive: false, lastHeartbeat: null },
    };
    return NextResponse.json(body, { status: 503 });
  }

  let client: IORedis | null = null;
  try {
    client = new IORedis(redisUrl, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      lazyConnect: true,
      enableOfflineQueue: false,
    });
    await client.connect();
    const [workerHeartbeat, waHeartbeat] = await Promise.all([
      client.get(WORKER_HEARTBEAT_KEY),
      messagingEnabled ? client.get(heartbeatKey()) : Promise.resolve(null),
    ]);

    const worker = serviceStatus(workerHeartbeat);
    const waStatus = messagingEnabled
      ? serviceStatus(waHeartbeat)
      : { alive: true, lastHeartbeat: null };

    const ok = pgOk && worker.alive && (!messagingEnabled || waStatus.alive);
    const body: ReadyBody = {
      ok,
      status: ok ? 'ready' : 'unready',
      postgres: { ok: pgOk },
      redis: { ok: true },
      worker,
      messaging: {
        enabled: messagingEnabled,
        alive: waStatus.alive,
        lastHeartbeat: waStatus.lastHeartbeat,
      },
      waRunner: waStatus,
    };
    return NextResponse.json(body, { status: ok ? 200 : 503 });
  } catch {
    const body: ReadyBody = {
      ok: false,
      status: 'unready',
      postgres: { ok: pgOk },
      redis: { ok: false },
      worker: { alive: false, lastHeartbeat: null },
      messaging: {
        enabled: messagingEnabled,
        alive: false,
        lastHeartbeat: null,
      },
      waRunner: { alive: false, lastHeartbeat: null },
    };
    return NextResponse.json(body, { status: 503 });
  } finally {
    try {
      await client?.quit();
    } catch {
      // ignore
    }
  }
}
