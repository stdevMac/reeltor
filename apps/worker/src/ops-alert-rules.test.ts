import { describe, expect, it } from 'vitest';
import { evaluateOpsRules, type OpsSnapshot } from './ops-alert-rules.js';

const NOW = Date.parse('2026-07-24T12:00:00.000Z');

function snapshot(overrides: Partial<OpsSnapshot> = {}): OpsSnapshot {
  return {
    now: NOW,
    workerHeartbeat: { at: new Date(NOW - 10_000).toISOString(), queues: {} },
    waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
    backupHeartbeat: { at: new Date(NOW - 3 * 3600_000).toISOString(), offsite: true },
    videosLast24h: { total: 20, failed: 1 },
    importsLast24h: [{ source: 'zonaprop', total: 10, failed: 1 }],
    whatsappSessions: [
      { userId: 'u1', connected: true, lastInboundAt: new Date(NOW - 3600_000).toISOString() },
    ],
    ...overrides,
  };
}

describe('evaluateOpsRules', () => {
  it('is silent on a healthy snapshot', () => {
    expect(evaluateOpsRules(snapshot())).toEqual([]);
  });

  it('fires when the worker heartbeat is stale', () => {
    const alerts = evaluateOpsRules(
      snapshot({ workerHeartbeat: { at: new Date(NOW - 300_000).toISOString(), queues: {} } }),
    );
    expect(alerts.map((a) => a.rule)).toContain('worker_heartbeat_stale');
    expect(alerts[0]?.severity).toBe('critical');
  });

  it('fires when a queue is wedged (old waiter AND no recent activity)', () => {
    const alerts = evaluateOpsRules(
      snapshot({
        workerHeartbeat: {
          at: new Date(NOW - 10_000).toISOString(),
          queues: {
            'process-video': {
              oldestWaitingAgeMs: 45 * 60_000,
              lastActivityAt: new Date(NOW - 60 * 60_000).toISOString(),
            },
          },
        },
      }),
    );
    const wedged = alerts.find((a) => a.rule === 'queue_wedged');
    expect(wedged?.subject).toBe('process-video');
  });

  it('does not fire queue_wedged on a healthy deep backlog', () => {
    const alerts = evaluateOpsRules(
      snapshot({
        workerHeartbeat: {
          at: new Date(NOW - 10_000).toISOString(),
          queues: {
            'process-video': {
              oldestWaitingAgeMs: 45 * 60_000,
              lastActivityAt: new Date(NOW - 2 * 60_000).toISOString(),
            },
          },
        },
      }),
    );
    expect(alerts.map((a) => a.rule)).not.toContain('queue_wedged');
  });

  it('fires when the newest backup is older than the threshold', () => {
    const alerts = evaluateOpsRules(
      snapshot({ backupHeartbeat: { at: new Date(NOW - 40 * 3600_000).toISOString(), offsite: true } }),
    );
    expect(alerts.map((a) => a.rule)).toContain('backup_stale');
  });

  it('stays quiet about an old one-off backup when no daily backup runs', () => {
    const backupHeartbeat = { at: new Date(NOW - 720 * 3600_000).toISOString(), offsite: false };
    expect(evaluateOpsRules(snapshot({ backupHeartbeat, backupScheduled: false }))).toEqual([]);
    expect(
      evaluateOpsRules(snapshot({ backupHeartbeat, backupScheduled: true })).map((a) => a.rule),
    ).toEqual(['backup_stale']);
  });

  it('does not email the default setup about a fresh local-only backup', () => {
    const alerts = evaluateOpsRules(
      snapshot({ backupHeartbeat: { at: new Date(NOW - 2 * 3600_000).toISOString(), offsite: false } }),
    );
    expect(alerts.map((a) => a.rule)).not.toContain('backup_stale');
  });

  it('fires on a video failure spike above the rate, ignoring tiny samples', () => {
    expect(
      evaluateOpsRules(snapshot({ videosLast24h: { total: 3, failed: 3 } })).map((a) => a.rule),
    ).not.toContain('video_failure_spike');
    expect(
      evaluateOpsRules(snapshot({ videosLast24h: { total: 20, failed: 12 } })).map((a) => a.rule),
    ).toContain('video_failure_spike');
  });

  it('fires when a connected WhatsApp number has received nothing for too long', () => {
    const alerts = evaluateOpsRules(
      snapshot({
        whatsappSessions: [
          { userId: 'u1', connected: true, lastInboundAt: new Date(NOW - 30 * 3600_000).toISOString() },
        ],
      }),
    );
    const a = alerts.find((x) => x.rule === 'whatsapp_inbound_stall');
    expect(a?.subject).toBe('u1');
  });

  it('never fires whatsapp_inbound_stall for a disconnected number', () => {
    const alerts = evaluateOpsRules(
      snapshot({ whatsappSessions: [{ userId: 'u1', connected: false, lastInboundAt: null }] }),
    );
    expect(alerts.map((a) => a.rule)).not.toContain('whatsapp_inbound_stall');
  });

  it('fires on a per-portal import failure spike', () => {
    const alerts = evaluateOpsRules(
      snapshot({ importsLast24h: [{ source: 'zonaprop', total: 12, failed: 11 }] }),
    );
    const a = alerts.find((x) => x.rule === 'import_failure_spike');
    expect(a?.subject).toBe('zonaprop');
  });
});
